# YUANSHI 统一模型（engine=yuanshi）

> 分支：`feat/yuanshi-integration` · 2026-12-17 实现基线；2026-12-18 校验。
> 相关：[快速开始](YUANSHI-QUICKSTART.md) · [演示](YUANSHI-DEMO.md) · [Windows 桌面应用](WINDOWS-APP.md) · [逐周期 MTF（legacy）](YUANSHI-MULTI-TIMEFRAME.md) · [YS 8 小时模型（legacy）](YUANSHI-INTEGRATION.md)。

`engine=yuanshi` 是 YUANSHI 当前的统一模型家族：一个 `538 → 384 → 192 → 3` 的网络用同一套权重覆盖 8 个基础周期与持有期。一个版本可以同时激活多个 profile；每个 profile 仍有独立的时间切分、验证门与 active 指针。`engine=mtf`（逐周期训练）与 `engine=ys`（43 因子、1 小时 bar、8 小时持有）保留为 legacy，旧端点与旧模型不变。**引擎名 `yuanshi` 与模型版本 `ys-unified-*` 是两个命名：**旧配置里的 `engine=unified` 仍可读，D-01 读入后归一化为 `yuanshi`；模型版本前缀 `ys-unified-`、`kind:"unified"`、`/v1/unified/*`、`train-unified` 命令名与状态目录 `unified/` 均不变（见第 15 节）。

## 1. 范围与当前结果

- 一键脚本默认走统一模型：`scripts/start-yuanshi-paper.ps1` 默认 `Engine=yuanshi`、`Timeframe=auto`；`scripts/yuanshi-unified-train.ps1` 默认一次训练 8 个 profile（`3m/5m/15m/1h/4h/8h/12h/24h`，`H=1`）。
- 模型只用量价数据（基础 19 因子 + 8 个上下文周期的摘要特征），标的为 Binance USDT 永续 BTC/ETH/SOL/BNB；标签只含价格收益，不含资金费；不接触交易所密钥，不发单。
- 2026-12-17 17:13Z 演示快照的真实训练：**8 个 profile 中 `4h`、`8h`、`12h` 通过验证门并 active，版本 `ys-unified-20261217-171257`，active map 为 `4h|1`、`8h|1`、`12h|1`**。`3m/5m/15m/1h/24h` 为 `rejected`，不是可交易周期；其中 `24h` 的 `val_net_mean` 转正（+1.88e−4），但方向准确率 0.4932 < 0.50，仍不过门。
- **过门集合不是固定的**：2026-12-17 17:26Z 在无 active 的干净状态 + 过期缓存复跑（`clean-test`），版本 `ys-unified-20261217-172623` 只有 `12h`、`24h` 过门（`4h`、`8h` 本次未过；`3m/5m/15m/1h` 仍不过），默认 `auto` 选中 `12h|1`。gate 边缘的 profile 会随数据窗口/缓存增量变化；`4h/8h/12h` 是 171257 快照，不是永久结论。见 6.2。
- 与逐周期上下文版 MTF 相比（171257 快照、同一批数据、同一门槛）：通过验证门的 profile 从 1 个（12h）增加到 3 个（4h/8h/12h）；12h 的 `direction_accuracy` 0.5100→0.5350、`val_net_mean` +7.02e−5→+2.85e−4；4h 与 8h 由未过门转为通过；`3m/5m/15m/1h` 的准确率反而低于逐周期版，仍 rejected，`24h` 仍 rejected。**统一模型不是所有周期都更好**，15m/5m 仍需改进。
- 结果来自单次留出段（每个 profile 最后 20% entry slots），不是组合净值，不是实盘准入证明，不保证盈利。
- `config.json` 的出厂 `yuanxi.engine` 仍是 `ys`（向后兼容）；`yuanshi-unified-train.ps1` 通过 gate 后、`start-yuanshi-paper.ps1` 启动时会把配置切到 `yuanshi`。手动切换见第 10、11 节。

## 2. 为什么从逐周期模型改为统一模型

`engine=mtf` 是每个 `(timeframe, horizonBars)` 一个模型、一组权重、一个 active 指针。它的问题：

- 每个模型的训练样本只来自自身周期的默认历史（3m 约 11,804 条、12h 约 3,004 条、24h 约 2,204 条），样本较少的慢周期更难通过验证门；
- 8 个周期需要 8 次独立训练与 8 套版本，逐周期结果里 2026-12-17 当天只有 12h 过门（上下文版），4h/8h 均未过；
- 跨周期共享的量价结构（例如 1h/4h 趋势与短周期波动）无法被同一个权重集合利用。

统一模型改成：一个 538 维输入、共享隐层、按 profile 条件化的网络，训练样本取 8 个 profile 训练切分的并集；profile 身份（timeframe one-hot、`log2(H)/log2(24)`、`H/24`）和上下文 8 槽（含 mask）作为输入的一部分；每个 profile 仍保留自己的时间切分、验证样本与验证门。一个版本可以同时让多个 profile 生效，也可以整体回退。

这不是把 8 个逐周期模型拼在一起：权重只有一套（`538→384→192→3`，三 seed）；profile 向量与 mask 决定同一套权重在不同周期、持有期上的行为；每个 profile 的验证集不参与训练，也不参与标准化拟合。效果上，171257 演示快照下过门 profile 由逐周期版的 1 个增至 3 个；但 17:26Z 另一份数据窗口/缓存增量的复跑为 2 个（12h/24h，4h/8h 未过），3m/5m/15m/1h 两次都不过。不能把“共享表示”写成对所有周期都有效，也不能把 4h/8h/12h 当成固定集合。

## 3. 设计依据：白皮书、Core 与 Handbook

Project-YUANSHI 的 [README](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/README.md) 列有白皮书、Theory 与 [Handbook](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/docs/quant/Handbook.md) 等材料：元始计划 V0.5 的《内外耦合反身学习与持续适应》、`YUANSHI_V05_White_Paper_ZH/EN`、`YUANSHI_V05_Theory_ZH_EN`、`docs/quant/Handbook.md`。它们讨论的核心不是具体价格因子，而是**把学习过程纳入评测**：

- 固定参考模型与候选副本，学习更新只发生在候选上；
- 独立数据验收：时间顺序隔离，验证数据不参与训练；
- 可回滚：候选未通过或退化时保留旧版本；
- 波动条件分桶：按市场波动状态拆分结果，检查提升来自哪些条件（四格残差 A/B/C/D、外部/内部差异、冲突门控）；
- 可塑性代价：Q 遗忘等约束，避免为新样本牺牲旧能力。

原量化 V0.2 已迁移其中一部分机制（见 Handbook 第 01、04–06、12–15、19 节）。**本次统一模型直接采用**：

| 机制 | 在本实现中的位置 |
| --- | --- |
| 时间顺序切分 | 每个 profile 按 `entry_ms` 最后 20% 的 entry slots 整体留出；同一时点的品种不跨训练/验证 |
| 独立留出验收 | 每个 profile 独立计算验证指标并独立过 gate（≥240/160/48、`direction_accuracy`≥0.50、`val_net_mean`>0） |
| 参考旧版本、可回滚 | 旧 active 版本保留；`POST /v1/unified/models/{version}/activate` 恢复该版本所有通过 gate 的 profile |
| 波动条件分桶 | 每个 profile 的验证样本按基础 `r1` 24 根标准差的中位数分 `low_vol`/`high_vol` 报告（`val_buckets`） |
| 三 seed 集成 | seed 41/42/43 各自从零训练，验证指标用三个 seed 输出的均值 |
| 验证门 | 保留逐周期 MTF 的同一门槛；`val_net_mean` 是逐样本、扣往返 16bps 的研究指标 |

**没有直接迁移**：四格梯度门控、候选副本的在线更新、Q 遗忘/可塑性代价、参考模型与候选并行的持续演化循环。统一模型是“离线历史显式训练 + 每 profile 独立留出验收 + 版本切换/回退”的工程实现，**不是完整 CIRL**；不应当把本文的验证门写成“已经实现 CIRL 的全部机制”。后续若要把四格残差门控或在线可塑性接入，需要另立实验与对照。

## 4. 输入与网络：538 维

| 段 | 维度 | 内容 |
| --- | ---: | --- |
| base | 456 | 基础周期 24×19 特征（同 MTF 的 19 个量价因子；基础周期本身） |
| context | 64 | 8 个上下文槽 × 每槽 8 个特征 |
| mask | 8 | 每个上下文槽是否可用：1 = 可用，0 = 缺失/空/无已收盘 bar/结构坏 |
| profile | 10 | 8 维 timeframe one-hot + `log2(H)/log2(24)` + `H/24` |

`538 = 456 + 64 + 8 + 10`。`feature_names` 共 101 个：19 个基础名 + 64 个 `ctx_<tf>_*` + 8 个 `ctx_mask_<tf>` + 8 个 `profile_tf_<tf>` + `profile_log_h`、`profile_h_norm`。`context_timeframes` 固定为 8 槽：`3m、5m、15m、1h、4h、8h、12h、24h`；`context_dim=64`、`mask_dim=8`、`profile_dim=10`、`input_dim=538`、`input_shape=[24, 19]`（基础窗口）。

### 4.1 上下文 8 槽

- 槽位顺序固定：`3m, 5m, 15m, 1h, 4h, 8h, 12h, 24h`。每个槽 8 个特征，顺序固定：`r1, r4, r12, r24, vol24, range, trend, vol_ratio`，名称 `ctx_<tf>_<name>`。
- 取 `j` = 该槽周期上满足 `ts + tf <= entry_ms` 的最后一根已收盘 K 线；不使用未来 bar。窗口按数组下标计，允许缺口，不要求连续。
- `r{k} = ln(close_j / close_{j-k})`（`j < k` 为 0）；`vol24` = `ln(close_k / close_{k-1})`（`k = j-23..j`）的总体标准差（ddof=0，`j < 24` 为 0）；`range = (high_j - low_j) / close_j`；`trend = close_j / mean(close_{j-23..j}) - 1`（`j < 24` 为 0）；`vol_ratio = ln((volume_j + 1e-12) / (mean(volume_{j-23..j}) + 1e-12))`（`j < 24` 为 0）。均为自然对数。
- **profile 自己的基础周期槽**由基础 bars 计算，恒为可用（mask=1）；`context_bars` 中若含基础周期键会被忽略；其余槽由 `context_bars` 提供。D-01 平台按 MTF 的默认上下文表为每个 profile 提供上下文（下表），不在集合中的槽在训练与实时预测时都是 0 + mask 0：

| profile 基础周期 | 可用槽（基础周期 + 默认上下文） | 其中 mask 1 的槽数 |
| --- | --- | ---: |
| 3m | 3m, 5m, 15m, 1h, 4h, 8h, 12h, 24h | 8 |
| 5m | 3m, 5m, 15m, 1h, 4h, 8h, 12h, 24h | 8 |
| 15m | 3m, 5m, 15m, 1h, 4h, 8h, 12h, 24h | 8 |
| 1h | 15m, 1h, 4h, 8h, 12h, 24h | 6 |
| 4h | 1h, 4h, 8h, 12h, 24h | 5 |
| 8h | 1h, 4h, 8h, 12h, 24h | 5 |
| 12h | 1h, 4h, 8h, 12h, 24h | 5 |
| 24h | 4h, 8h, 12h, 24h | 4 |

- 缺失槽（未提供、空数组、该品种缺失、entry 前无已收盘 bar、结构非法）在训练与预测中都按 0 填充并置 mask 0；**mask=0 的槽不是“零填后当有效值使用”**，它作为输入的一部分参与训练。
- 与 legacy MTF 的区别：MTF 缺上下文是训练 400、预测跳过该品种；统一模型不跳过、也不因缺槽报错，而是用 mask 0 继续。训练时 `context_bars` 结构非法（非对象、未知上下文周期键、未知/重复品种键、K 线结构/OHLC/时间对齐/递增/taker 非法）仍返回 400 `invalid_context_bars`；预测时结构非法只把该槽当不可用。
- 直接调用 `/v1/unified/forecast` 时建议只提供训练时用过的槽位（默认上下文集合），避免把训练中恒为 mask 0 的槽填成 mask 1；平台自身不会这样传。

### 4.2 网络、目标与标准化

- 网络：`538 → 384 → 192 → 3` GELU MLP；三 seed（41、42、43）各自从零训练，输出取均值；目标 `[net, up, down] / 0.01` 截断 ±12；smooth L1；AdamW；默认 30 epochs、batch 128、lr 8e-4、weight decay 0.005、grad clip 1.0；`warm_start=false`。
- 标准化：基础 19 特征用训练并集上的 `mean/std`；上下文 64 维用训练并集上的 `ctx_mean/ctx_std`（mask-0 的零上下文也参与拟合；无偏 ddof=1，下限 1e-6）；mask 与 profile 直接使用原值，不标准化；不做 ±6 裁剪。`ctx_mean/ctx_std`（各 64 个 float）随三 seed checkpoint 保存；`GET /v1/unified/models` 的版本记录不含这两个数组（`ctx_mean/ctx_std` 只用于加载 checkpoint 时校验与标准化）。
- `size` 与 MTF 相同：模型输出 `up`/`down` 先截断到 `[0.0005, 0.25]`；`perps.ledger.sizes` 中 `net >= 0` 时 `adverse = clip(down, 0.002, 0.2)`，否则 `adverse = clip(up, 0.002, 0.2)`；`threshold = 0.0016 + 0.15 × adverse`；`size = sign(net) × clip((|net| − threshold) / adverse, 0, 1) × min(0.60, 0.008 / adverse)`；`size=0` 即空仓。
- `feature_digest` = `sha256`（最终 538 维 float32 小端字节：base 456 + context 64 + mask 8 + profile 10）。

## 5. 训练、切分与验证门

### 5.1 数据与样本

- 默认 profile：`3m|1`、`5m|1`、`15m|1`、`1h|1`、`4h|1`、`8h|1`、`12h|1`、`24h|1`（`-Timeframes` / `--timeframes` 可选子集；`-HorizonBars` / `--horizon` 可改同一持有根数；服务 API 支持 `timeframe|horizon_bars` 的任意组合，最多 64 个 profile）。
- 默认 4 品种 BTC/ETH/SOL/BNB；基础历史根数同 MTF：`3m` 3000、`5m` 2500、`15m` 2000、`1h` 1500、`4h` 1200、`8h` 1000、`12h` 800、`24h` 600 根/品种（`-HistoryBars` / `--bars` 可覆盖）。
- 每个 profile 的上下文需求：按 MTF 默认上下文表，每上下文根数 `max(40, ceil(基础根数 × 基础周期 / 上下文周期) + 40)`。
- 样本与标签沿用 MTF：`entry = open[i+1]`、`exit = open[i+1+H]`、`net = exit/entry − 1`、`up = max(high)/entry − 1`、`down = 1 − min(low)/entry`；不含资金费。
- 切分：每个 profile 各自按 `entry_ms` 最后 `round(slots × 0.2)` 个 entry slots 留出验证；同一时点的四个品种不跨训练/验证。训练集取 8 个 profile 训练切分的**并集**；验证集按 profile 分别保留、分别计算指标。
- 训练前逐 profile 检查样本数：总样本 ≥240、训练 ≥160、验证 ≥48；任一个 profile 不满足就整体返回 400 `insufficient_data`（`details.failures` 列出各 profile 的原因）；不会只训练“够数”的那部分 profile。
- 本次 8 profile 样本合计 48,832 条（训练 39,072、验证 9,760）：3m 11804/9444/2360、5m 9804/7844/1960、15m 7804/6244/1560、1h 5804/4644/1160、4h 4604/3684/920、8h 3804/3044/760、12h 3004/2404/600、24h 2204/1764/440（总/训练/验证）。

### 5.2 验证门与版本

- 每个 profile 独立过同一验证门：指标有限；`direction_accuracy ≥ 0.50`；`val_net_mean > 0`，其中 `val_net_mean = mean(size × net − |size| × 0.0016)`，为逐样本研究指标、不是组合净值（同一时点多个品种、重叠持有期会偏乐观）。
- 只要至少一个 profile 通过：版本 active，所有通过 gate 的 key 的 active 指向该版本；未通过的 key 保持**原有 active 不变**（不会因本次训练被清空）。
- 全部 profile 都不过：版本保存为 `rejected`，active 不变；脚本退出码 3。
- 版本状态：任一 key 指向它 → `active`；通过过 gate 但当前没有 key 指向 → `archived`；没有任何通过 profile → `rejected`。旧版本文件保留。
- `POST /v1/unified/models/{version}/activate`：把该版本**所有通过 gate 的 profile** 设为 active；旧 active 指针被替换（旧版本变 archived，可再次 activate 回滚）。若版本没有通过 profile → 422 `unified_gate_not_passed`；不存在 → 404 `unified_model_not_found`。
- 手动作业一次只跑一个（并发 409 `unified_training_busy`）；同步调用，D-01 客户端超时 900 秒。没有后台自动训练、自动替换、预测台账或 outcome 回流；训练只用请求里的历史 K 线。
- 整体指标（`metrics`）只用于展示与对比，不参与 gate：`val_loss/zero_loss/direction_accuracy/val_mae_net` 为按 `val_samples` 加权；`val_net_mean` 为各 profile 的等权均值；`val_net_mean_weighted = val_net_sum / val_samples`；`val_net_sum/trades/val_samples` 为求和。

## 6. 真实数据结果（2026-12-17 快照）

**171257 演示快照**：2026-12-17 17:11–17:13 UTC 左右，在真实 Binance 历史、默认 4 品种 × 默认根数、8 个 profile（`H=1`）、默认上下文、默认训练参数与门槛下跑出。`val` 为每个 profile 最后 20% entry slots 的验证样本；`val_net_mean` 已扣往返 16bps。

| profile | 输入维 | 样本（总/训练/验证） | direction_accuracy | val_net_mean | val_loss | trades | 验证门 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `3m` | 512 | 11804 / 9444 / 2360 | 0.484322 | −0.00000866 | 0.0126 | 74 | 未过（dir + net） |
| `5m` | 512 | 9804 / 7844 / 1960 | 0.480612 | −0.00001201 | 0.0184 | 115 | 未过（dir + net） |
| `15m` | 512 | 7804 / 6244 / 1560 | 0.483333 | −0.00006195 | 0.0473 | 217 | 未过（dir + net） |
| `1h` | 496 | 5804 / 4644 / 1160 | 0.487931 | −0.00018563 | 0.1964 | 443 | 未过（dir + net） |
| `4h` | 488 | 4604 / 3684 / 920 | 0.517391 | +0.00004862 | 0.6027 | 524 | **通过 → active** |
| `8h` | 488 | 3804 / 3044 / 760 | 0.534211 | +0.00008144 | 0.7890 | 451 | **通过 → active** |
| `12h` | 488 | 3004 / 2404 / 600 | 0.535000 | +0.00028451 | 0.8541 | 372 | **通过 → active** |
| `24h` | 480 | 2204 / 1764 / 440 | 0.493182 | +0.00018768 | 1.2945 | 304 | 未过（dir） |

- 版本 `ys-unified-20261217-171257`；active map：`{"4h|1": "ys-unified-20261217-171257", "8h|1": "...", "12h|1": "..."}`。`3m/5m/15m/1h` 同时方向准确率 <0.50 且 `val_net_mean` <0；`24h` 的 `val_net_mean` 为正（+1.88e−4）但方向准确率 0.4932 <0.50，仍不过门。
- `12h` 的 `val_net_sum` 为 +0.17071；`4h` +0.04473、`8h` +0.06190、`24h` +0.08258。这些是验证样本逐笔 PnL 之和，不是组合净值；`+0.00028451` 是 12h 每个验证样本平均约 +2.85bp。
- 本次 registry 还保留 `ys-unified-20261217-171127` 与 `ys-unified-20261217-171221` 两个旧版本，三次运行的 passed 集合与 8 个 profile 的指标相同；当前 active 为 `171257`。
- 设备 `cuda`：`171127` 训练 29.65 秒、wall 60.28 秒（首次抓取 + 训练）、峰值 GPU 251.02MB（预留 416MB）；`171257` 训练 28.40 秒、wall 29.19 秒（缓存命中）、峰值 GPU 251.66MB（预留 416MB）。
- 纸面 runner 记录（同一状态、`engine=yuanshi`、`timeframe=4h`、`horizonBars=1`、真实 Binance 公开行情）：4 条有效预测、开 2 笔（`SOLUSDT` long、`BNBUSDT` short，`strategyIds=["yuanshi"]`），权益 100,000 → 99,983.62（含开仓成本），`failures=0`。记录只说明链路可运行，不是收益证明。
- 结果来自单次留出段；行情、历史根数、随机种子与门槛都会改变数值。4h/8h 的 `val_net_mean` 只有约 4.9bp / 8.1bp（每样本），余量很小；不能把过门当作未来收益或实盘准入。**换数据窗口/缓存增量后过门集合会变**：17:26Z 复跑（`172623`）为 `12h/24h`，4h/8h 未过，见 6.2。

### 6.1 与逐周期上下文版 MTF 的对比

同一批 2026-12-17 默认数据、同一门槛；MTF 为带多周期上下文的逐周期版本（见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md) 4.3），Unified 为本次统一模型：

| profile | MTF（legacy）direction_accuracy | MTF val_net_mean | Unified direction_accuracy | Unified val_net_mean | 结果变化 |
| --- | ---: | ---: | ---: | ---: | --- |
| `3m` | 0.493644 | −0.00001226 | 0.484322 | −0.00000866 | 仍 rejected |
| `5m` | 0.504592 | −0.00002938 | 0.480612 | −0.00001201 | 仍 rejected |
| `15m` | 0.503205 | −0.00008578 | 0.483333 | −0.00006195 | 仍 rejected |
| `1h` | 0.510345 | −0.00027740 | 0.487931 | −0.00018563 | 仍 rejected |
| `4h` | 0.500000 | −0.00031510 | 0.517391 | +0.00004862 | 未过 → 通过 |
| `8h` | 0.532895 | −0.00003653 | 0.534211 | +0.00008144 | 未过 → 通过 |
| `12h` | 0.510000 | +0.00007019 | 0.535000 | +0.00028451 | 通过 → 通过，指标更高 |
| `24h` | 0.513636 | −0.00063314 | 0.493182 | +0.00018768 | 仍 rejected（net 转正、dir 不足） |

- 通过 gate 的 profile：MTF 仅 `12h|1`；Unified 为 `4h|1`、`8h|1`、`12h|1`。同样数据下统一模型的过门覆盖面更大，12h 的两项指标更高，4h/8h 由未过门转为通过。
- 统一模型并非每个周期都更好：`3m/5m/15m/1h` 的 `direction_accuracy` 低于逐周期版（它们的 `val_net_mean` 仍为负，只是亏损更小）；`24h` 的净收益转正但方向准确率降到 0.4932，仍过不了门。`15m/5m` 仍需要新的特征、标签或训练方案。
- 旧的无上下文 MTF 基线（加入上下文前）同样只有 12h 过门（12h 0.531667 / +0.00041008），见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md) 4.4；它与本文不是同一组模型。
- `engine=ys`（43 因子、1 小时 bar、8 小时持有）与 MTF/Unified 的 `8h|1`（8 小时 bar、持有 1 根、19 因子+上下文）口径不同，不能直接对比；YS 2026-11 至 12 的样本外研究为负，仍只作为 legacy。

### 6.2 2026-12-17 17:26Z 复跑：数据窗口与缓存增量会改变过门集合

17:26Z 用独立状态根 `clean-test` 复跑：**无 active 统一模型**，复制了演示缓存但缓存已旧（24 条序列命中、8 条序列需补页），执行默认 `start-paper --engine unified --timeframe auto`（即无 active 时先训练全部 8 个 profile，`auto` 不再被当成字面周期）。以下数值核对自 `clean-test/state/yuanxi/service/unified/registry.json`：

| profile | direction_accuracy | val_net_mean | 验证门 |
| --- | ---: | ---: | --- |
| `3m` | 0.500000 | −0.00001256 | 未过（net） |
| `5m` | 0.507143 | −0.00001427 | 未过（net） |
| `15m` | 0.503205 | −0.00005441 | 未过（net） |
| `1h` | 0.494828 | −0.00016115 | 未过（dir + net） |
| `4h` | 0.508696 | −0.00005536 | 未过（net） |
| `8h` | 0.527632 | −0.00021463 | 未过（net） |
| `12h` | 0.520000 | +0.00038322 | **通过 → active** |
| `24h` | 0.504545 | +0.00015105 | **通过 → active** |

- 版本 `ys-unified-20261217-172623`；active map 仅 `12h|1`、`24h|1`；默认 `auto` 按 3m→24h 取最快通过项 → **`12h|1`**（不是 4h）；纸面 runner 正常启动。
- 本次训练 `29.3 秒`、wall `41.4 秒`、`device=cuda`、`cacheHits=24`、`fetchedPages=8`；`duration_ms=29336`、峰值显存 251.02MB。对比 171127 首次全量（wall 60.28 秒）与 171257 缓存全命中（wall 29.19 秒），这次介于两者之间（部分缓存过期、只补了需要的页）。
- 与 171257 的差别来自数据窗口/缓存增量，未改门槛、模型或训练参数：4h、8h 的 `val_net_mean` 由正转负而未过；24h 的方向准确率从 0.4932 升到 0.5045 且净收益保持正，转为通过；3m/5m/15m 仍因 `val_net_mean` ≤0 未过（3m 的方向准确率恰为 0.500000，但净收益为负）；1h 仍是方向与净收益都不足。
- 结论：`4h/8h/12h` 是 17:13Z 演示快照（171257）的 active 集合；`12h/24h` 是 17:26Z 复跑（172623）的 active 集合。两者都来自真实数据与同一默认流程，说明 gate 边缘的 profile 对数据窗口与缓存更新敏感；**不能写“稳定通过 4h/8h/12h”，也不能把 `auto` 固定写成 4h**。旧 active 保留策略不变（新版本只更新通过 key，未通过 key 保持旧 active）；`clean-test` 原本无 active，所以只有 12h/24h。
- `clean-test` 是独立状态根，不是演示主状态；演示主状态 `demo-state` 仍为 171257（4h/8h/12h），见 [YUANSHI-DEMO.md](YUANSHI-DEMO.md)。

## 7. 与旧 MTF / YS 的关系

| 家族 | engine | 服务端点 | 训练入口 | 设备 | 状态 |
| --- | --- | --- | --- | --- | --- |
| 统一模型 | `yuanshi` | `/v1/unified/*` | `yuanshi-unified-train.ps1`、`train-unified`、`POST /d01/api/yuanxi/unified/train`、元始页「启动训练」 | CUDA（默认）/CPU 回退 | 当前默认方向 |
| 逐周期 MTF | `mtf` | `/v1/mtf/*` | `yuanshi-mtf-train.ps1`、`train-mtf`、`POST /d01/api/yuanxi/mtf/train` | CPU | legacy，保留用于对比/回退 |
| YS 8 小时 | `ys` | `/v1/forecasts`、`/v1/models` 等 | `POST /v1/training/jobs`、服务自动训练挑战者 | CPU | legacy；默认 `config.engine` 仍为 `ys` |

- 三个家族各自维护注册表与权重目录：YS `<home>/registry.json` + `models/`；MTF `<home>/mtf/`；Unified `<home>/unified/`。互不共享权重、样本或 active 指针。
- 旧 `/v1/mtf/*` 与 `/v1/forecasts` 的行为、参数与门槛不变；`yuanshi-mtf-train.ps1` / `train-mtf` / `start-yuanshi-paper.ps1 -Engine mtf|ys` 仍可用。
- 统一模型只做历史训练与只读预测，不写预测台账、不回流训练；`ys` 的预测 → 标签 → 挑战者训练链路不受影响。

## 8. GPU、设备与 CPU 回退

- 服务启动参数 `--device auto|cuda|cpu`，或环境变量 `YUANSHI_DEVICE`（`--device` 优先）。默认 `auto`：`torch.cuda.is_available()` 为真用 CUDA，否则 CPU；显式 `cuda` 在没有可用 CUDA 时也回退 CPU（日志告警），不崩溃；`cpu` 强制 CPU。
- **只影响统一模型**：统一模型的训练与推理使用解析出的 `device`；`engine=ys` 与 `engine=mtf` 在本版本仍固定 CPU（`/health` 的 `legacy_device` 恒为 `cpu`）。
- `/health` 在旧字段之外新增（旧字段含义不变）：`device`（统一模型实际设备）、`unified_device`、`legacy_device`（`cpu`）、`cuda_available`、`gpu_name`、`torch_version`、`torch_cuda_version`、`unified_training`、`unified_active`；原有 `mtf_training`、`mtf_active`、`active_version`（YS）保留。
- 本次验证环境：NVIDIA GeForce RTX 4060 Ti（16380 MiB 显存）、驱动 560.94、`torch 2.6.0+cu124`（`torch.version.cuda=12.4`）；`/health` 返回 `device=cuda`、`cuda_available=true`、`gpu_name="NVIDIA GeForce RTX 4060 Ti"`、`legacy_device="cpu"`。真实训练与推理走 CUDA。
- 实测（默认 8 profile）：首次全量 wall 60.28 秒（抓取约 30.6 秒 + 训练 29.65 秒），峰值显存 251.02MB（PyTorch allocated）/416MB（reserved）；缓存命中 wall 29.19 秒（训练 28.40 秒）。这是本机单次数据，不是性能基准。
- GPU 只在上述 RTX 4060 Ti + cu124 组合上验证；其它显卡、驱动与 CUDA 版本未验证。CPU 回退能跑通（测试覆盖显式 `cpu` 与 `cuda` 不可用回退）；合成 8-profile 小数据冒烟中 CUDA 22.1 秒、CPU 47.3 秒（非真实数据、非性能基准；真实默认数据的 CPU 耗时未测）。需要强制 CPU 时设 `YUANSHI_DEVICE=cpu`（脚本环境变量会传给服务），或直接 `python -m yuanxi_service serve --device cpu`。
- 测试默认把 `YUANSHI_DEVICE=cpu` 固定（CPU-hermetic）；`test_unified.py` 的 `UnifiedCudaTests` 在 CUDA 可用时单独验证 GPU 训练/推理与显式 CPU 回退。
- D-01 一键脚本不单独暴露 `--device`；用 `YUANSHI_DEVICE` 环境变量或直接启动服务传 `--device`。Windows 应用自动启动服务时不设置 `YUANSHI_DEVICE`，由服务自行选 CUDA/CPU；详见 [WINDOWS-APP.md](WINDOWS-APP.md)。

## 9. 历史数据缓存

统一训练需要 8 个周期 × 4 个品种 = 32 条 `(symbol, interval)` 序列；同一条序列会被多个 profile 复用（例如 3m 既是 3m profile 的 base，也是 5m/15m profile 的上下文）。`unified-collector.js` 先算每个周期的 `need[tf]`（该周期被 base 或 context 使用的最大根数）：

| 周期 | 单品种需求根数 | 说明 |
| --- | ---: | --- |
| `3m` | 10040 | 15m profile 的上下文（2000×15/3+40） |
| `5m` | 6040 | 15m profile 的上下文（2000×15/5+40） |
| `15m` | 6040 | 1h profile 的上下文（1500×60/15+40） |
| `1h` | 9640 | 12h profile 的上下文（800×12+40） |
| `4h` | 3640 | 12h profile 的上下文（800×12/4+40） |
| `8h` | 1840 | 12h profile 的上下文（800×12/8+40） |
| `12h` | 1240 | 24h profile 的上下文（600×24/12+40） |
| `24h` | 600 | 24h profile 的 base（600） |

- 每条序列只抓一次：`mapLimit(..., 4)` 并发，每页最多 1000 根，最多 50 页；只取在 `nowMs` 前已收盘的 bar；返回的 8 列行原样交给服务校验。`need` 是目标值，实际落盘行数可能因分页多几根（本次 `4h` 3645、`8h` 1845、`12h` 1245、`24h` 600）。
- 缓存目录：`<状态根>/state/yuanxi/cache/bars/`（`D01_STATE_DIR` 可改；默认 `~/.dsh/d01-quant/state/yuanxi/cache/bars`），每个 `(symbol, interval)` 一个 `<SYMBOL>-<tf>.json`：`{version: 1, symbol, timeframe, fetchedAt, rows}`；保留最近 `max(need, 20000)` 行。本次 32 个文件共 12,757,761 字节（约 12.2MB）。
- 语义（`nowMs` 为逻辑时钟，不设墙钟 TTL）：
  - **hit**：缓存行数 ≥ need 且最后已收盘 bar 距 `nowMs` 不超过 2 个周期的跨度 → 不发任何网络请求；
  - **partial**：缓存过期 → 只从最新已收盘页补尾部，直到接上缓存；若仍不足再从缓存最旧 bar 之前补旧；缓存新鲜但不够长 → 直接从最旧 bar 之前向前补旧；
  - **miss**：无可用缓存 → 从最新已收盘 bar 向前翻页直到 ≥ need。
  - 合并按 ts 去重、保留缺口、不做前向填充；抓取失败（网络/格式/行数不足）写入 `errors` 且不缓存；缓存损坏或版本不符按 miss 处理并在下次成功时覆盖；缓存写失败记 `cache:<SYMBOL>:<tf>`。
- 实测（4 品种、默认历史）：首次 32 次 miss、176 页、保存 32 个文件，wall 60.28 秒（训练 29.65 秒）；第二次 32 次 hit、0 页、wall 29.19 秒（训练 28.40 秒）。首轮 4 品种抓取约 30–40 秒（受网络与限流影响）。
- 当前 `yuanshi-control.mjs` / 面板没有 `--no-cache` 开关；`noCache: true` 是 `collectUnifiedHistory` 的库级选项（测试/调用方可用）。需要强制重抓时，在训练结束后移走或清空缓存目录，下一次训练会重新翻页；或改用 `D01_STATE_DIR` 指向新状态根。缓存只影响取数，不改变模型或 gate。
- 连续抓多个周期/多次重训仍可能触发 Binance 418 限流；失败会进 `dataErrors`，缺 base 的 profile 被跳过，若没有任何可用 profile 则训练不开始。等几分钟再试；缓存命中后不再触发取数。

## 10. 接口

### 10.1 模型服务（`yuanxi_service`）

默认 `127.0.0.1:8787`；`YUANSHI_SERVICE_TOKEN` / `--token` 设置后 `/v1/*` 需 `x-yuanshi-token`，`/health` 匿名。`/v1/unified/train` 请求体上限 **64MB**（其它 `/v1/*` 为 8MB）。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /v1/unified/models` | 全部统一版本、`active` map、每版本 `profiles`（含 metrics/gate/val_curve/val_buckets/training_history）、`gate`、`metrics`、`training`（device、峰值显存、耗时、training_history、split）、`context_timeframes` 等元数据 |
| `POST /v1/unified/train` | 请求体 `{profiles, options?}`；`profiles` 的键为 `timeframe\|horizon_bars`，值为 `{timeframe, horizon_bars, bars, context_bars?}`；同步训练；返回 `{ok, model, active, active_version, passed_profiles, rejected_profiles, previous_active, elapsed_ms}` |
| `POST /v1/unified/forecast` | `{timeframe, horizon_bars, bars, context_bars?}`；只读；按 active map 中该 profile 的版本预测；返回 `{ok, kind:"unified", model_version, timeframe, horizon_bars, entry_ms, exit_ms, made_at, context_timeframes:[8 槽], forecasts, skipped}` |
| `POST /v1/unified/models/{version}/activate` | 激活该版本所有通过 gate 的 profile；返回 `{ok, active, active_version, previous_active, changed, model}` |
| `GET /health` | 旧字段 + `device`、`unified_device`、`legacy_device`、`cuda_available`、`gpu_name`、`torch_version`、`torch_cuda_version`、`unified_training`、`unified_active` |

- `profiles`：非空对象，键为 `timeframe|horizon_bars`（`timeframe` 取 8 周期之一，`horizon_bars` 1–24，键必须与内部字段一致），最多 64 个；每个 profile 的 `bars` 为 `{BTC: [[ts, open, high, low, close, volume, quote, taker_buy_quote], ...], ...}`（也接受 `BTCUSDT` 键），至少 48 根、连续、最后一根结束于该 profile 的入场边界（与 MTF 相同；训练时按样本构建规则取数）。
- 训练错误码的归类：`invalid_profiles`（`profiles` 缺失/空/非对象/项非对象/超过 64 个，或 profile 内 `timeframe`/`horizon_bars` 非法）、`invalid_profile_key`（键不是 `tf|H` 或与内部字段不一致）、`invalid_bars`（profile 的 `bars` 各类错误统一归此，`details.profile` + `cause_code`）、`invalid_context_bars`、`insufficient_data`、`invalid_options`、`invalid_request`；forecast 顶层 `timeframe`/`horizon_bars` 非法仍是 `invalid_timeframe` / `invalid_horizon`，基础 bars 错误仍可返回 `invalid_bars` / `invalid_symbol` / `duplicate_symbol`。
- `context_bars` 为 `{tf: {BTC|BTCUSDT: rows}}`；结构非法、未知上下文周期键、未知/重复品种键 400 `invalid_context_bars`（会带 `profile`）；缺失/空/无已收盘 bar 只让对应槽 mask 0。
- `options` 同 MTF 的 11 项（`epochs`、`batch_size`、`lr`、`weight_decay`、`seeds`、`val_fraction`、`min_samples`、`min_train`、`min_val`、`min_direction_accuracy`、`min_val_net`）；越界 clamp 并写入训练记录，未知键 400 `invalid_options`。
- forecast 的 `bars` 规则与 MTF 相同：至少 48 根、连续、最后 bar 结束于当前入场边界；`entry_ms` 必须是最新网格边界，否则 400 `not_entry_boundary`；该 profile 没有 active 返回 409 `no_active_unified_model`。基线问题进 `skipped`：`missing_bars`、`symbol_not_trained`、`insufficient_bars`、`gap_in_window`、`feature_error`、`non_finite_output`。**上下文缺失不产生 skipped**，只置 mask 0。
- 其它错误：`invalid_profiles`、`invalid_profile_key`、`invalid_bars`、`invalid_request`、`insufficient_data`（400）；`unified_training_busy`、`unified_version_conflict`（409）；`unified_model_not_found`（404）；`unified_gate_not_passed`（422）；`unified_model_error` / `unified_inference_error` / `unified_training_failed`（500）。验证门不过仍返回 200，`model.status="rejected"`。
- 预测项字段与 MTF 相同（16 个：`symbol/venue/timeframe/horizon_bars/entry_ms/exit_ms/made_at/direction/net/up/down/threshold/strength/size/model_version/feature_digest`）；顶层多 `kind:"unified"` 与 `context_timeframes`。

### 10.2 D-01 平台

| 方法与路径 | 作用 |
| --- | --- |
| `POST /d01/api/yuanxi/unified/train` | 拉取/复用缓存历史并训练统一模型；`timeframes`（数组或逗号串，默认 8 个）、`horizonBars`、`historyBars`（或 `bars`）、`symbols`、`options` 可覆盖 |
| `POST /d01/api/yuanxi/train` | 按当前 `engine` 触发：`yuanshi` → 统一训练全部 8 profile；`mtf` → 当前周期逐周期训练；`ys` → YS 训练作业 |
| `POST /d01/api/yuanxi/promote` | 版本号以 `ys-unified-` 开头 → `activate`（恢复该版本所有通过 profile）；`ys-mtf-` 开头 → MTF activate；其它 → YS promote |
| `POST /d01/api/yuanxi/reject` | 不支持统一模型/MTF（用重训或 activate 回退）；YS 仍可拒绝 shadow |
| `POST /d01/api/yuanxi/config` | 可保存 `engine`（`yuanshi`、`mtf`、`ys`、`rules`）、`timeframe`、`horizonBars`、`delaySec`、`graceSec`、`historyBars` 等 |
| `GET /d01/api/yuanxi/status` | `engine=yuanshi` 时返回当前 profile 的预测、active 版本、统一模型列表（含各 profile 效果）、最近刷新 |

- D-01 的 `engine=yuanshi` 复用 MTF 调度：按配置的 `timeframe` + `horizonBars` 走 5 秒 `delaySec`、30 秒 `graceSec`、`stalePolicy=flatten`、`primary|advisory`、`prewindow` 语义与风险/执行链路；预测请求走 `/v1/unified/forecast`，实时上下文按 MTF 默认上下文表采集。
- 版本回退：`元始`页模型列表对当前 profile 的 archived 统一版本提供「回退」（`promote` → `ys-unified-*` → activate）；或直接 `POST /v1/unified/models/{version}/activate`。
- 统一模型不支持 `reject`（通过重训或 activate 管理）。

## 11. 使用与调度

```powershell
# D-01 仓库根目录。一次训练 8 个 profile（默认 H=1、4 品种、默认历史、GPU 优先、缓存复用）
.\scripts\yuanshi-unified-train.ps1
# 只训练部分周期 / 指定品种与基础历史
.\scripts\yuanshi-unified-train.ps1 -Timeframes 3m,15m,1h,12h -HorizonBars 1 -Symbols BTC,ETH -HistoryBars 2000
# 等价跨平台入口
node scripts\yuanshi-control.mjs train-unified --timeframes 3m,15m,1h,12h --horizon 1 --bars 2000
# 只训练不切换配置
.\scripts\yuanshi-unified-train.ps1 -NoConfigure
```

- `yuanshi-unified-train.ps1` / `train-unified`：启动服务（没有则拉起）→ 采集/复用历史 → 一次训练统一模型 → 输出 JSON 摘要：`version`、`status`、`device`、`architecture`、`input_dim`、`elapsed_ms`、`wall_ms`、`passed_profiles`、`rejected_profiles`、`profiles[]`（每行 acc/net/val_loss/val_samples/trades/reasons）、`cache`（hits/partial/misses/fetchedPages/saved）、`uniqueCounts`、`dataErrors`、`selected_profile`。
- 至少一个 profile 过门 → 退出码 0；通过 gate 的 profile 全部 active；脚本默认把 D-01 配置切到 `engine=yuanshi`，`timeframe` 取**最快通过**的 profile（顺序 3m→24h；171257 演示快照为 4h，17:26Z 复跑 172623 为 12h），`horizonBars` 取该 profile 的 H。`-Timeframes` 可限定只训练哪些 profile（例如 `-Timeframes 8h` 只训练 8h，通过后配置即 8h；`--timeframe` 是 control 的单数写法）。全部不过 → 退出码 3，版本 `rejected`，旧 active 与配置不变。
- 首次训练需要抓 32 条历史（约 30–40 秒，可能触发 418）；之后命中缓存约 29 秒（其中训练约 28 秒）。`-HistoryBars` 只控制基础周期根数；上下文根数按比例放大并多取 warm-up。
- 纸面 runner 默认：

```powershell
# 默认 Engine=yuanshi、Timeframe=auto（演示快照 171257 选 4h；复跑 172623 选 12h）；无 active 时先训练 8 个 profile；默认目标 +2% / -1% / 24h / 最多 40 笔
.\scripts\start-yuanshi-paper.ps1
# 指定已有 active 的 profile、目标、品种；-ForceTrain 强制重训；-HistoryBars 控制训练基础根数
.\scripts\start-yuanshi-paper.ps1 -Timeframe 8h -HorizonBars 1 -ProfitPct 2 -LossPct 1 -Hours 24 -MaxTrades 40 -Symbols BTC,ETH -ForceTrain
# legacy：逐周期 MTF / YS
.\scripts\start-yuanshi-paper.ps1 -Engine mtf -Timeframe 12h
.\scripts\start-yuanshi-paper.ps1 -Engine ys
```

- `Timeframe=auto`：从 `/v1/unified/models` 的 active map 里按 `3m→5m→15m→1h→4h→8h→12h→24h` 取第一个有 active 的 profile（演示快照 171257 为 4h；17:26Z 复跑 172623 为 12h）；无 active 或带 `-ForceTrain` 时先训练全部 8 个 profile，再取最快通过项。**`auto` 只表示“取最快通过项”，不保证固定是 4h**。`-Timeframe 4h|8h|12h` 只使用/训练该 profile（已有该 profile 的 active 时直接复用；需要训练时只训练该 profile）。`-Symbols`、`-HistoryBars`、`-ForceTrain` 对 `Engine=yuanshi` 与 `Engine=mtf` 生效；`-TickSeconds` 对所有引擎生效。
- 脚本按顺序：启动服务 → 若无 active 或 `-ForceTrain` 先训练 → 把 `universe` 设为所选加密永续（默认四品种）→ 启动无头纸面 runner。`trading.mode=live` 时直接拒绝；不会把模式改成 live；止盈/止损/时长/最多笔数只是本轮停止条件，不保证盈利。
- 调度与执行：一次 4h/1 预测对应 `4h` 的入场网格；K 线收盘后等待 `delaySec` 取数；`[madeAt, exit + graceSec)` 内有效；信号进入原 `composeEntryDecision` / `modelUpdatePolicy`；`flat` 平仓不反手；`|size|/0.60` 作为风险预算折扣；风控、账本、对账、锁与 smart 规则不变。有效信号缺失按 `stalePolicy`；首次无预测只禁止新开。
- 面板「元始」页的「启动训练」按当前 `config.engine` 触发：`yuanshi` 时训练全部 8 个 profile；`ys` 时触发 YS 挑战者；`mtf` 时训练当前周期。**面板没有直接选择 `engine/timeframe` 的控件**；用上面的训练脚本、`-Engine` 参数、或 `POST /d01/api/yuanxi/config` 的 `engine`/`timeframe`/`horizonBars` 切换。
- Windows 桌面应用：解压便携包后双击 `D-01 Cockpit.exe`（或 `D-01 Cockpit.cmd`）；应用自动启动/复用本机 YUANSHI 服务，但不改 D-01 配置（默认 `engine=ys`、`enabled=false`；1.0.54 起新出厂默认 `engine=yuanshi`，`enabled` 仍为 `false`）。要看统一模型，先按上面用脚本训练并切换到 `yuanshi`（与桌面应用使用同一 `D01_STATE_DIR`），或使用预置的演示状态；步骤见 [WINDOWS-APP.md](WINDOWS-APP.md) 与 [YUANSHI-DEMO.md](YUANSHI-DEMO.md)。桌面应用默认 8787，`YUANSHI_PYTHON` 指定 Python，`YUANSHI_DEVICE=cpu` 可强制 CPU。
- 在 Windows 上从 DSH 终端启动 exe 时需清掉 `ELECTRON_RUN_AS_NODE`，或直接用 `D-01 Cockpit.cmd`；详见 [WINDOWS-APP.md](WINDOWS-APP.md) 6 节。

## 12. 驾驶舱「统一模型效果」

`packages/cockpit/client.js` 的「元始」视图新增「统一模型效果」卡片。仅当状态里的模型包含统一模型（`kind === 'unified'` 或带 `profiles`）时渲染；优先取 `status==='active'` 的统一版本，否则取第一个；旧 `ys` / `mtf` 状态不显示该卡片、保持原有布局；`engine=yuanshi` 但没有统一模型时显示空态。

- 顶部：GPU/CPU 设备标签（读模型 `device` / `training.device` / `/health` 的 `device`，`cuda|gpu` 显示为 `GPU · CUDA`，`cpu` 显示 `CPU`）、统一模型版本、架构、输入维度、训练耗时、峰值显存、整体方向准确率、整体 `val_net_mean`、验证门 profile、上下文周期、训练参数。
- 按周期表（固定顺序 `3m→24h`）：周期、持有 H、方向准确率、扣费后 `val_net_mean`（bp）、`val_loss`、验证样本、交易数、验证门（通过/未过 + 原因）。数据来自 `profiles[<key>].metrics/gate`。
- 点击任一行：显示该 profile 的**验证累计收益曲线**（`val_curve`：按 `entry_ms` 排序的逐样本 `size×net − |size|×0.0016` 累加，最多 60 点，末值即 `val_net_sum`）、**训练损失**（`training_history`：每 epoch 的 `train_loss`，30 点）、**波动分桶**（`val_buckets`：按基础 `r1` 24 根标准差的中位数分 `low_vol`（≤中位数）与 `high_vol`（>中位数），各报 `direction_accuracy`、`val_net_mean`、`val_samples`；`by:"base_r1_std_24"`；波动为常数时按稳定排序对半分桶）。
- 单位：方向准确率按 0..1 小数显示为 %；`val_net_mean` 与 `cum_net` 为原始小数收益，界面 ×10000 显示为 bp；负值红色、正值绿色；曲线画零线。
- 只读：不新增请求、按钮或定时器；复用现有 15s 轮询与 `/d01/api/yuanxi/status`；`GET /v1/unified/models` 的版本数据由服务提供。
- 12h 的分桶示例（registry）：低波动 300 样本 `direction_accuracy=0.5833`、`val_net_mean=+5.88e−5`；高波动 300 样本 `direction_accuracy=0.4867`、`val_net_mean=+5.10e−4`。说明不同波动条件下的表现不同，不能只看一个总体均值。
- 测试：`tests/yuanxi-ui.test.mjs` 10 项，覆盖统一模型检测、8 周期表、曲线/分桶/训练损失、旧状态兼容与空态、无新增写请求/定时器/依赖、生成 `client.js` 与 bundle 一致。截图见 [YUANSHI-DEMO.md](YUANSHI-DEMO.md)。

## 13. 验证记录（2026-12-17 实现，2026-12-18 校验）

| 检查 | 结果 |
| --- | --- |
| 平台 YUANSHI 单测 | `node --test "tests/yuanxi-*.test.mjs"` → **102 / 102** 通过（`yuanxi-unified-collector` 11、`yuanxi-mtf` 11、`yuanxi-ui` 10、`yuanxi-client` 6、`yuanxi-collector` 19、`yuanxi-decision` 8、`yuanxi-paper` 4、`yuanxi-protocol` 22、`yuanxi-provider` 7、`yuanxi-scripts` 4） |
| 全量 Node 回归 | `node --test "tests/*.test.mjs"` → **411 项：410 pass，1 fail**；唯一失败为本机未授予 Windows 符号链接权限的 `import-export` 用例（环境问题，不是本次改动） |
| 服务端单测 | `python -m unittest discover -s yuanxi_service/tests -p "test_*.py"` → **179 tests OK**（121 YS + 45 MTF + 13 `test_unified.py`） |
| 统一模型测试覆盖 | `test_unified.py` 13 项：特征契约/`profile_vector`/digest；预测上下文槽语义；report 辅助（分桶/曲线/整体指标）；设备解析；两 profile 训练/元数据/预测；每 profile 独立 gate 的部分通过与 archive/rollback；训练校验错误与 `insufficient_data`；options/horizon/profile/history/`BTCUSDT` 键；forecast base 跳过与边界/错误；重启持久化/损坏 registry/缺失 checkpoint；HTTP 端点/鉴权/64MB 限制；CLI `--device`；CUDA 训练/推理与显式 CPU 回退。 |
| 平台统一模型测试 | `tests/yuanxi-unified-collector.test.mjs` 11 项：默认 profile/need、3 profile 切片与“每序列只抓一次”、8 profile、缓存 hit、过期只补尾部、缓存不足向前补旧、失败记录、`noCache`、损坏/错版本缓存、horizon/非法输入、多页默认历史。`tests/yuanxi-ui.test.mjs` 10 项（见 12 节）。 |
| 真实数据训练 | 见第 6 节：171257 快照 8 profile 仅 `4h/8h/12h` 过门并 active（`ys-unified-20261217-171257`；171127/171221/171257 指标一致）；17:26Z 复跑 `ys-unified-20261217-172623` 仅 `12h/24h` 过门、auto 选 `12h`（4h/8h 未过，见 6.2）。 |
| 缓存实测 | 首次：32 miss、176 页、保存 32 文件、wall 60.28s；二次：32 hit、0 页、wall 29.19s；缓存 12.2MB。 |
| 真实纸面 runner | `engine=yuanshi, timeframe=4h`：4 条有效预测、2 笔持仓（SOLUSDT long、BNBUSDT short，`strategyIds=["yuanshi"]`）、权益 100,000→99,983.62；只说明链路可运行。 |
| Windows 应用 | 见 [WINDOWS-APP.md](WINDOWS-APP.md) 7 节：最终包 `apps/desktop/dist/D-01 Cockpit-win32-x64/` 与 `D-01 Cockpit-1.0.51-win32-x64.zip`（BUILD-INFO：zip 151,022,963 字节、约 144MiB；builtAt 2026-12-17T17:18:48Z）；自动启动/复用服务、CUDA、只读锁等验证。 |
| 演示产物 | 见 [YUANSHI-DEMO.md](YUANSHI-DEMO.md)；`docs/demo/` 已有 62 秒录屏（2560×1440，ffmpeg gdigrab）与 4 张截图（统一模型效果、12h 曲线/分桶、训练窗口、预测与版本）。 |

测试数会随收尾变化，以仓库最终测试输出为准。

## 14. 限制

- 验证门只基于每个 profile 的单次时间留出（最后 20% entry slots），不是多窗口、多市场阶段的稳定性证明；通过不等于未来收益，也不是实盘准入证明。171257 快照中 4h/8h 的 `val_net_mean` 仅约 4.9bp / 8.1bp（每样本），12h 约 2.85bp；17:26Z 复跑中过门的 12h/24h 也仅约 +3.83bp / +1.51bp（每样本），4h/8h 转负；余量很小。
- **过门集合随数据窗口/缓存增量变化**：171257 快照中 `3m/5m/15m/1h/24h` 为 `rejected`（24h net 正但方向 0.4932 <0.50）；17:26Z 复跑中 `24h` 转为通过（0.504545 / +1.51e−4），`4h/8h` 转为未过（net 为负），`3m/5m/15m/1h` 仍 rejected。不能把任一组 profile 写成固定可交易集合；15m/5m 两次都未过，仍需改进，不能写成“多周期都可交易”。
- `val_net_mean` / `val_net_sum` / `val_curve` 都是验证样本的逐笔研究指标，不是组合净值；同一时点多个品种、重叠持有期会偏乐观，未计资金费、滑点/手续费只按往返 16bps 近似，未模拟盘口深度、强平、保证金与容量。
- 统一模型不做资金费、持仓量、宏观与 ETF 因子；标签不含资金费；只用 BTC/ETH/SOL/BNB 的 USDT 永续。
- 真实训练为同一 2026-12-17 数据窗口附近的 171257 演示快照与 17:26Z 的 172623 复跑（不同数据窗口/缓存增量，单机）；未做多窗口、多随机种子重复、跨市场或滚动重训。171127/171221/171257 指标相同只说明同数据下可复现；171257 与 172623 的过门集合不同，说明 gate 边缘 profile 的稳健性不足，不是稳定性证明。
- GPU 只在 RTX 4060 Ti + torch 2.6.0+cu124 上验证；其它 GPU/驱动/CUDA 未验证；CPU 回退能运行但速度未测；统一模型的 GPU 显存（约 251MB allocated / 416MB reserved）是本次 8 profile 默认历史的数值，会随数据量增长。
- 历史缓存是 D-01 侧文件，没有后台刷新与 TTL；过期只在下一次训练时补尾部；首次抓取与连续重训可能触发 Binance 418；缓存目录可整体删除重建。
- 统一模型没有自动训练/自动替换；不写预测台账、不回流训练；`ys` 的自动训练与回流链路仍为 legacy 行为。`config.json` 出厂 `engine` 仍为 `ys`，需要脚本或配置切到 `yuanshi`。
- 未验收真实账户下单、真实资金费结算、多个完整月的观察、Windows 代码签名/安装器；纸面 runner 只在 `trading.mode=paper` 下工作。桌面应用不内嵌 Python/torch，需要可用的 Python 环境（见 [WINDOWS-APP.md](WINDOWS-APP.md) 9 节）。
- 统一模型不是完整 CIRL：四格梯度门控、候选副本在线更新、可塑性代价未实现；白皮书/Theory 的理论主张未被本次训练验证。
- 结果不构成投资建议；不保证盈利或达到某个收益目标。

## 15. 命名与运行回退（桌面 1.0.54 起）

这一节对应平台侧的运行选项；服务端只提供模型家族，不实现 `rules` 与回退逻辑。更完整的机器矩阵、配置和排查见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。

### 15.1 引擎名与模型版本

| 项 | 值 | 说明 |
| --- | --- | --- |
| 引擎（`yuanxi.engine`） | `yuanshi`、`mtf`、`ys`、`rules`、`macro` | `yuanshi` 是统一模型（出厂默认）；`mtf`/`ys` 是旧模型；`rules` 是 D-01 经典规则策略，不调用模型；`macro` 是元始宏观模型（1.0.57 新增；当前主 config 已由 `yuanshi` 切到 `macro`） |
| 旧引擎别名 | `unified` | 旧配置/旧脚本里的 `engine=unified` 仍可读，归一化为 `yuanshi`；新文档与新配置写 `yuanshi` |
| 统一模型版本 | `ys-unified-YYYYMMDD-HHMMSS`（如 `ys-unified-20261217-171257`） | 模型家族/训练版本前缀，不改；注册表仍在 `<home>/unified/` |
| 模型 API 与类型 | `/v1/unified/*`、`kind:"unified"`、`unified_active` | 指模型家族/接口，不改；`unified_active` 是 active profile 数 |
| 训练命令/脚本 | `yuanshi-unified-train.ps1`、`train-unified`、`POST /d01/api/yuanxi/unified/train` | 命名词干是模型家族，不改 |
| 出厂默认 | `yuanxi.enabled=false`、`engine=yuanshi`、`autoFallback=true`、`fallbackEngine=rules` | 1.0.54 起 `engine` 默认由 `ys` 改为 `yuanshi`；`enabled` 仍默认关闭。**1.0.57 当前主 config 已实际切到 `engine=macro`（主纸面采用宏观模型）；出厂默认值与当前运行配置是两回事** |

- 元始页会把“引擎 `yuanshi`”和“统一模型版本 `ys-unified-…`”分开展示，不再出现两个 `unified` 并列。训练脚本/`yuanshi-control` 写配置时写 `engine=yuanshi`；`start-yuanshi-paper.ps1` 默认 `-Engine yuanshi`（旧 `-Engine unified` 作为别名仍接受）。
- `engine=unified` 的历史 config、`engine=unified` 的旧说明/旧脚本调用不用手改；D-01 读入后按 `yuanshi` 运行。旧 `ys`、`mtf` 配置不变。
- `rules` 只存在于 D-01 平台配置；`yuanxi_service` 不认识 `rules`，`GET /v1/unified/models` 等模型接口不变。

### 15.2 模型无信号时的回退

回退只看模型引擎有没有有效模型信号；和 GPU/CPU 是两层（第 8 节是设备层）。

| 配置 | 适用 | 行为 |
| --- | --- | --- |
| `autoFallback=true`（默认）、`fallbackEngine=rules`（默认） | `engine=yuanshi`/`mtf`/`ys` | 服务不可用、当前 profile 无 active、无有效预测等 → 新开仓回退经典 D-01 规则；模型恢复有有效信号后自动切回模型 |
| `autoFallback=true`、`fallbackEngine=flat` | 同上 | 模型无信号时不开新仓；已有仓位按 D-01 原风控管理；模型恢复后自动恢复 |
| `autoFallback=false` | 同上 | 不回退规则；模型无信号时保持不开新仓，等模型恢复 |
| `engine=rules` | 任意机器 | 始终用经典 D-01 规则，不使用模型预测；不依赖模型服务、GPU 或 torch |

- 配置入口：元始页「运行与回退」控件与提示条；`POST /d01/api/yuanxi/config` 的 `{engine, autoFallback, fallbackEngine}`；或 `config.json` 的 `yuanxi` 字段。脚本没有单独的 fallback 参数；`start-yuanshi-paper.ps1 -Engine yuanshi|mtf|ys|rules` 选引擎，`yuanshi-control.mjs start-paper --engine ...` 同效。
- 回退不清理账本、模型、缓存或持仓记录，也不改注册表/active map；它改变的是无模型信号时的决策来源。已有仓位继续按 D-01 风控、止损/目标与既有 `stalePolicy` 处理；`flat` 只禁止新开仓。细节与常见问题见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md) 第 4、6 节。
- 提示：元始页会提示当前状态——无 CUDA 已用 CPU、强制 CPU、当前为规则引擎、已回退 `rules`/`flat`、自动回退已关闭。文案以 1.0.54 界面为准；含义与运行兼容性文档一致。

### 15.3 无 GPU、CPU 与 macOS

- 默认 `YUANSHI_DEVICE=auto`：有可用 CUDA（NVIDIA + CUDA 版 torch）用 GPU，否则用 CPU；`cpu` 强制 CPU，`cuda` 要求 GPU。**没有 GPU 不是切到 `rules` 的条件**：统一模型在 CPU 上仍可训练/推理，只是慢；想不用模型时显式 `engine=rules`。
- 旧 `ys`/`mtf` 仍用 CPU（`legacy_device=cpu`），不因 `YUANSHI_DEVICE=cuda` 改用 GPU。
- macOS 没有 1.0.53/1.0.54/1.0.55 Windows 安装版；用 DSH 插件或仓库 `.sh` 脚本 + CPU 版 torch，`auto` 会选 CPU。具体见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md) 第 2、5 节与 [RELEASING.md](RELEASING.md)。
- 发版/安装包/`latest.yml`/更新通道见 [RELEASING.md](RELEASING.md) 与 [WINDOWS-APP.md](WINDOWS-APP.md) 第 11–14 节；1.0.55 的改动见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)；1.0.54 见 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)。

## 16. 元始训练室（1.0.55，宏观增强研究模型）

1.0.55 的元始页新增「元始训练室 · 宏观增强模型」，是独立研究线（Project-YUANSHI/tools/yuanshi_macro/）：116 维多源输入（K 线技术、跨资产宏观、加密/链上代理、Federal Register 政策计数、时间/事件）、1D CNN + MLP（137,122 参数）。它只写 <状态根>/state/yuanxi/macro/，**不注册进 /v1/unified/models、不改 active map、不参与 /v1/unified/forecast 或 paper**；线上仍是 171257。

真实结果：**65% 未达到**——所有 run 的 test overall acc 0.492–0.524、20% 高置信档 0.485–0.571、10% 档最高 0.586；netMean 全负（约 −0.0016 到 −0.0023），低于 alwaysDown 基线；--online 是历史 walk-forward + 独立滚动 holdout 门控回放，不是实盘反馈，“越用越强”不保证；model.pt 尚未接入推理。数据源限制（无完整新闻/政治库；政策=Federal Register 关键词+事件日历+资产代理）、逐 profile/online 表、训练室命令与限制见 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)；1.0.55 改动与安装包见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)。
## 17. 上线与 7 天宏观模拟盘（1.0.56）

1.0.56 的元始训练室新增「上线与 7 天模拟盘」：把宏观研究模型部署到它**自己的独立模拟账户**并跑 7 天 UTC 边界模拟盘，支持手动/自动门控微调。它使用 state/yuanxi/macro/live/ledger.json、orecasts.jsonl、outcomes.jsonl、experience/、evolution.json；**不与主 D-01 state/paper.json 混用、不真实下单、不改变线上 171257/active map/主纸面**；“上线”只是让宏观模拟盘使用部署的 MacroCNN。真实 run 的 warmup 回放为 656 预测/149 笔模拟交易、权益 100,000→93,410.26（−6.59%）、acc 52.13%、高置信 51.96%@31.10%；首轮门控微调 ACCEPTED（holdout 128；0.5469→0.6953），部署切到 ys-macro-ft-20261217-191516；warmup 是历史回放，live 交易到 19:16Z 为 0，7 天最终结果未知，65% 目标未达。进程不保活、7 天后需重新上线/启动。详见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) 与 [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)。
## 18. 主引擎 engine=macro 与模型版本（1.0.57）

1.0.57 起元始宏观模型接成 D-01 主引擎 **engine=macro**。engine=macro 时主 D-01 的纸面/实盘路径使用 state/yuanxi/macro/deploy.json 指向的宏观模型（当前 ys-macro-ft-20261218-064452），**只吃 source='live' 的宏观 live 预测**；warmup 永不进主交易信号；只覆盖 BTC/ETH/SOL/BNB；仅 highConf===true && confidence>=deploy.threshold（0.1928419）且 deploy.active 时生成信号；size=sign×clamp(0.30+0.60×confidence,0.30,0.60)，entryMs=slot（宏观预测 slot−1ms），alidUntilMs=slot+span+grace。无 live/非高置信 → covered 4、无 signal、stalePolicy=flatten；当前 utoFallback=false/allbackEngine=flat，不回退 ules；engine=macro 不启动 yuanxi_service、不训练/刷新该服务。

- **当前主 config**：enabled=true, engine=macro, timeframe=4h, horizonBars=1, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten；universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]；	rading.mode=paper；主 paper 已 reset 为 100,000、无仓无交易，session running（约 07:06Z→12-25 07:06Z，goals 999/999/168h/99999）。**这是主纸面，不是实盘；实盘尚未启用**（无交易所密钥、paper、无真实下单；同一 engine=macro 的实盘路径已接，但不能写成“已实盘/已赚钱”）。下一 live 4h/8h 边界 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z），主纸面下一 tick 起使用；实际以 state 为准。
- **统一模型 171257 仍是 unified active**（171127/171221 archived；active map 4h|1/8h|1/12h|1 未变）；但当前主 config 已不在 yuanshi，主引擎使用 deploy 指向的宏观模型。切回 engine=yuanshi 时 171257 仍可用；engine=macro 时统一效果卡隐藏，统一模型不参与主决策。
- **模型版本区**：yuanxi.models/macroModels 现同时包含宏观版本（kind:'macro'）：当前部署 ys-macro-ft-20261218-064452（active）、baseline ys-macro-20261217-191405（archived）、历史 ys-macro-ft-20261217-191516（archived）；显示父版本/创建时间/profiles/门控。宏观版本**没有统一的晋升/回退/拒绝按钮**；由 deploy/evolution.json 与微调 holdout 门控管理（manual refresh/start training/promote/eject 对 macro 拒绝）。engine=macro 下统一列表（3 个 ys-unified-*）仍显示，另有“宏观研究模型 · 主引擎当前部署”组。
- 独立元始宏观模拟盘仍跑（pid 12580；deploy t-20261218-064452；当前快照 warmup 656/656/96 trades、eq 99,691.57（−0.31%）、acc 56.10%、hc 57.76%@17.68%（116）、经验 656；下一 live 边界 08:00Z）；它是独立 experiment/experience 账户，与主 state/paper.json 两本账。微调晋升 → deploy 更新 → 主引擎下一 tick 用新版本；**主纸面/实盘真实成交、滑点、手续费未回灌 experience**（当前经验为独立 loop 同信号固定 1-bar 结果），真实反馈闭环未完成。**65% 仍未达**；warmup 是历史回放、独立模拟当前为负收益；7 天最终未知；不保证盈利/越用越强。详见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)、[RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)。
## 19. 1.0.58：全量模型 v2（full）与手动部署/回退

1.0.58 起 engine=macro 当前部署 **full v2 ys-macro-20261218-081830**（341 维 / 440,354 参数：base 102 + 上下文 45 + 衍生品 17 + 额外宏观 30 + 中国术数/历法 133，另静态 14；阈值 .20618413）。full 是 macro 训练器重训的新模型，**不是把 unified 的 538 维权重拼进来**；它借用了“多周期上下文”同类特征并在 macro 特征集里实现，与 unified registry/权重/接口无关。统一模型 ys-unified-* 仍是 3 个（171257 active；171127/171221 archived）；主 config 仍是 engine=macro，切回 engine=yuanshi 才用 171257。模型版本区宏观组 4 个（full active；191405 baseline、t-064452、t-191516 archived）；archived 行可「部署 / 回退到此版本」→ POST /d01/api/yuanxi/macro/deploy（无单独 rollback；回退=deploy 旧版本）；阈值按版本 sidecar 自动切换（full .20618413、base/ft .1928419）；主引擎下一 tick、loop 下一 live 边界生效，运行中 loop 不重启；旧 slot 旧版本行被忽略（ersion_mismatch）。full 需新 live.py（旧 loop 手动 stop/start；新 run 08:25:39Z、pid 42032）。真实对照与结论（65% 未达、full 非全面优、术数无科学证据）见 [YUANSHI-ALL.md](YUANSHI-ALL.md)；当前运行与 warmup 回放警示见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) §0；1.0.58 资产/界面改动见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)。