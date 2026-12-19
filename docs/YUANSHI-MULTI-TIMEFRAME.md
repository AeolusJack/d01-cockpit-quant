# YUANSHI 多周期（engine=mtf）

> 分支：`feat/yuanshi-integration` · 实现基线：2026-12-17 工作树；2026-12-18 增加多周期上下文输入。
> **本文是 legacy：逐周期模型（`engine=mtf`）。新默认是统一模型 `engine=yuanshi`（旧值 `unified` 仍可读，归一化为 `yuanshi`），见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)；首次使用见 [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)；`engine=ys` 见 [YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md)；无 GPU/CPU、规则引擎与运行回退见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。**

`engine=mtf` 是 YUANSHI-MTF 模型族：按 `(timeframe, horizonBars)` 独立训练、验证和激活。每个模型以基础周期的 24×19 窗口为主输入，并可追加若干上下文周期的 8 项摘要特征（见 3.3）；上下文为空时退回 456 维基础模型。它与 `engine=ys`（43 因子、1 小时 bar、8 小时持有，`ys-perps-0.2.0`）不共享权重；`ys` 的权重与配置不能直接用于 3m/5m/15m/4h/12h/24h。

2026-12-18 起，一键脚本默认改为统一模型（[YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)）：一套 `538→384→192→3` 权重覆盖 8 个 profile。逐周期 MTF 保留为 legacy，用于对比与回退：`yuanshi-mtf-train.ps1`、`train-mtf`、`start-yuanshi-paper.ps1 -Engine mtf`、`POST /d01/api/yuanxi/mtf/train`、`/v1/mtf/*` 均保留，行为与门槛不变。`engine` 取值见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)：`yuanshi`（统一模型，默认）、`mtf`、`ys`、`rules`（经典规则）；`unified` 作为旧别名仍可读。本文的 4.3/4.4 结果保留为 legacy 对比；同一批数据下统一模型为 4h/8h/12h 过门（见统一模型文档 6.1）。

## 1. 范围

- 支持周期：`3m`、`5m`、`15m`、`1h`、`4h`、`8h`、`12h`、`24h`；`horizonBars` 1–24。每个 `(timeframe, horizonBars)` 有自己的 active 模型；可选多周期上下文输入（`contexts`，见 3.3）。
- 数据源固定为 Binance USDT 永续公开 K 线（`24h` 取 `1d` 日线，UTC 对齐）；即使执行在 OKX，模型输入仍是 Binance 永续 K 线。
- 平台按配置的周期采集、调用服务、按信号执行；账户、杠杆、止损/目标、移动止损、相关性/集中度、对账与恢复暂停仍由 D-01 原有逻辑负责。
- MTF 只用量价因子（含上下文的 8 项量价摘要），不使用资金费、持仓量、宏观与 ETF 数据；标签只含价格收益，资金费由纸面账本或交易所结算处理。这些输入仍属于 `engine=ys` 与盘面大脑。
- MTF 预测不写预测台账，不自动回流训练，没有后台自动训练或自动替换；更新模型靠重新拉历史训练。`ys` 的预测 → 标签 → 挑战者训练链路不受影响。
- 本 legacy 路径的配置 `timeframe=12h`、`horizonBars=1`（1.0.54 出厂默认 `engine=yuanshi`；旧配置可能仍是 `ys`；跑 MTF 需要脚本或配置显式切到 `mtf`）。**2026-12-17 默认数据（含默认多周期上下文）下，逐周期 MTF 只有 `12h|1` 通过验证门；其余 7 个周期为 `rejected`，没有 active 模型，不是可交易周期。** 无上下文基线同样只有 `12h|1` 过门，见 4.4。新默认统一模型见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)（171257 快照 4h/8h/12h 过门；17:26Z 复跑 12h/24h）。

## 2. 周期、网格与 tick

| 参数 | 默认与范围 | 说明 |
| --- | --- | --- |
| `timeframe` | `12h`；`3m/5m/15m/1h/4h/8h/12h/24h` | K 线周期 |
| `horizonBars` | `1`；1–24 | 预测未来多少根 K 线 |
| `delaySec` | `5`；0–60 | K 线收盘后等待多久取数 |
| `graceSec` | `30`；0–300 | 上一份预测在 `exit` 后最多沿用多久 |
| `historyBars` | `null`；120–10000 | 训练每品种历史根数；`null` 时用第 4 节默认表 |

- `entry` 落在 `timeframe × horizonBars` 的边界上：`entryMs = k × timeframe × horizonBars`；`exitMs = entryMs + horizonBars × timeframe`。例：`15m + 4` 在 UTC 每小时整点入场；`1h + 8` 在 UTC 00/08/16 入场；`24h + 1` 在 UTC 00:00 入场。
- K 线收盘 `B` 后等待 `delaySec` 取数，`readyAt = entry + delaySec`。请求的最后一根已收盘 K 线必须结束于当前入场边界，否则服务返回 400 `not_entry_boundary`。
- 预测在 `[madeAt, exitMs + graceSec)` 内有效；新预测未到时，上一份预测在 `graceSec` 内仍可用。
- DSH 面板的自动 tick 为 60 秒。无头纸面 runner 按周期缩短默认 tick：`3m`/`5m` 15 秒、`15m` 20 秒、`1h` 45 秒、其余 60 秒；`--tick-seconds` 可调（5–300）。在 60 秒 tick 下，`3m`/`5m`/`15m` 的入场与出场最多滞后一个 tick；高波动时实际成交价与标签用的开盘价有偏差。

## 3. 模型、因子与标签

### 3.1 标签

对最后一根已收盘 K 线 `i`（收盘时刻 `B = ts_i + timeframe`），`entry` 为 `B`、`exit = B + H × timeframe`，`H = horizonBars`：

```text
entry = open[i+1]
exit  = open[i+1+H]
net   = exit / entry - 1
up    = max(high[i+1 .. i+H]) / entry - 1
down  = 1 - min(low[i+1 .. i+H]) / entry
```

标签不含资金费。`net/up/down` 都按小数收益记录。

### 3.2 基础周期因子与网络

每根 K 线 19 个因子，24 根连续 K 线构成输入窗口，共 `24 × 19 = 456` 维。滚动窗口按 K 线根数计，不假设周期长度。

| 组 | 因子 |
| --- | --- |
| 收益 | `r1`、`r3`、`r6`、`r12`、`r24`（收盘对数收益） |
| 形态 | `range`（(高−低)/收）、`body`（收/开−1）、`close_pos`（收盘在高低区间中的位置） |
| 量能 | `turnover`（报价额/24 根均值）、`vol_ratio`（成交量/24 根均值）、`taker`（主动买入占比×2−1） |
| 趋势与时钟 | `trend`（收盘/24 根均价−1）、`sin`、`cos`（UTC 日内相位）、`weekend` |
| 品种 | `sym_btc`、`sym_eth`、`sym_sol`、`sym_bnb` 一维指示 |

无上下文（`C = 0`）时网络为 `456 → 192 → 96 → 3` 的 MLP（GELU）；有上下文（`C > 0`）时为 `(456 + 8C) → 256 → 128 → 3`，见 3.3。三 seed（41、42、43）集成。目标 `[net, up, down] / 0.01` 截断 ±12，smooth L1，AdamW；默认 30 epochs、batch 128、lr 8e-4、weight decay 0.005、grad clip 1.0。标准化只用训练集的统计量。

`size` 分两步算。第一步，模型输出的 `up`/`down` 先截断到 `[0.0005, 0.25]`。第二步，复用 `perps.ledger.sizes`：`net >= 0` 时 `adverse = clip(down, 0.002, 0.2)`，`net < 0` 时 `adverse = clip(up, 0.002, 0.2)`；`threshold = 0.0016 + 0.15 × adverse`；`size = sign(net) × clip((|net| − threshold) / adverse, 0, 1) × min(0.60, 0.008 / adverse)`。`size = 0` 即空仓。注意 `[0.0005, 0.25]` 是模型 `up/down` 输出的截断区间，`[0.002, 0.2]` 是 `sizes` 内部对 `adverse` 的截断区间，两者不是同一个参数。

### 3.3 多周期上下文输入

同一个模型除基础周期 `timeframe` 的 24×19 窗口外，还可接收若干上下文周期的摘要。上下文周期列表由训练请求顶层的 `contexts` 给出：有序、去重、取 8 个周期之一；缺省、`null` 或 `[]` 表示无上下文（456 维基础模型）。服务端只校验周期合法、去重与顺序；D-01 平台固定使用下表的默认集合（顺序即特征顺序，且不含基础周期本身）：

| 基础周期 | 默认上下文 `contexts` |
| --- | --- |
| `3m` | `5m`、`15m`、`1h`、`4h`、`8h`、`12h`、`24h` |
| `5m` | `3m`、`15m`、`1h`、`4h`、`8h`、`12h`、`24h` |
| `15m` | `3m`、`5m`、`1h`、`4h`、`8h`、`12h`、`24h` |
| `1h` | `15m`、`4h`、`8h`、`12h`、`24h` |
| `4h` | `1h`、`8h`、`12h`、`24h` |
| `8h` | `1h`、`4h`、`12h`、`24h` |
| `12h` | `1h`、`4h`、`8h`、`24h` |
| `24h` | `4h`、`8h`、`12h` |

- 每个上下文周期贡献 8 个特征，固定顺序：`r1`、`r4`、`r12`、`r24`、`vol24`、`range`、`trend`、`vol_ratio`；名称 `ctx_<tf>_<name>`，例如 `ctx_15m_r1`、`ctx_15m_vol_ratio`。`feature_names = 基础 19 个 + 各上下文 8 个（按 contexts 顺序）`，`feature_count = 19 + 8C`，上下文维 `context_dim = 8C`。
- 对每个样本的 `entry_ms = E`，取该上下文周期上最后一根满足 `ts + ctx_tf <= E` 的已收盘 K 线 `j`；不使用未来 bar。上下文历史可以早于基础历史（warm-up），允许缺口、不要求连续；窗口按数组下标取，缺口不影响公式。
- 8 个特征（自然对数）：
  - `r{k} = ln(close_j / close_{j-k})`，仅 `j >= k` 时计算，否则 0（`k` 取 1、4、12、24）；
  - `vol24` = `ln(close_k / close_{k-1})`（`k = j-23..j`）的总体标准差（ddof=0），仅 `j >= 24`，否则 0；
  - `range = (high_j - low_j) / close_j`，`j >= 0` 即可；
  - `trend = close_j / mean(close_{j-23..j}) - 1`，仅 `j >= 24`，否则 0；
  - `vol_ratio = ln((volume_j + 1e-12) / (mean(volume_{j-23..j}) + 1e-12))`，仅 `j >= 24`，否则 0。
- 模型输入：基础窗口展平 24×19 = 456 维后追加上下文向量 8C 维，`input_dim = 456 + 8C`。`C = 0`：`456 → 192 → 96 → 3`；`C > 0`：`D → 256 → 128 → 3`，均为 GELU MLP、三 seed，目标与训练参数同 3.2。`input_shape` 仍是基础窗口的 `[24, 19]`，`input_dim` 才是实际输入维度。
- 标准化：基础特征用训练集的 `mean/std`（19 维）；上下文特征单独用训练集拟合的 `ctx_mean/ctx_std`（8C 维，无偏标准差 ddof=1，下限 1e-6），都只在训练切分上拟合并在各 seed 中冻结；不做 ±6 裁剪（与旧 MTF 相同）。
- 模型元数据（注册表条目、checkpoint 与 `GET /v1/mtf/models` 的每个版本）记录 `context_timeframes`、`context_feature_names`、`context_dim`、`input_dim`、`architecture` 以及 `feature_names`/`feature_count`；上下文模型另存 `ctx_mean`、`ctx_std`。`C = 0` 时 `context_timeframes=[]`、`context_feature_names=[]`、`context_dim=0`、`input_dim=456`、`architecture="456->192->96->3"`，无 `ctx_mean/ctx_std`。旧 registry/checkpoint 没有这些字段时按 `C=0` 默认值加载。
- 上下文只是同一模型输入的一部分，不是额外信号源；训练/验证切分、门槛与 `size` 计算都不变。

## 4. 训练数据与验证门

### 4.1 历史与切分

平台从 Binance 合约公开 K 线拉取训练数据，按品种和周期取默认根数（`-HistoryBars` / `--bars` / `historyBars` 可覆盖）：

| 周期 | 默认根数/品种 | 约覆盖 |
| --- | ---: | ---: |
| `3m` | 3000 | 6.3 天 |
| `5m` | 2500 | 8.7 天 |
| `15m` | 2000 | 20.8 天 |
| `1h` | 1500 | 62.5 天 |
| `4h` | 1200 | 200 天 |
| `8h` | 1000 | 333 天 |
| `12h` | 800 | 400 天 |
| `24h` | 600 | 600 天 |

默认按 `BTC/ETH/SOL/BNB` 四个品种合并训练一个模型（`-Symbols` / `--symbols` 可只选其中若干）。历史拉取失败按品种记录；只选部分品种时验证门槛不变，合并样本数可能不足。

切分以 `entry_ms` 为单位：最后 `round(时点数 × 0.2)` 个时点整体作为留出验证，同一时点的四个品种不跨训练/验证。训练集内估计标准化均值/方差，验证集不参与拟合。

多周期上下文：训练请求另带 `contexts` 与 `context_bars`（格式见第 8 节）。平台按 3.3 默认表为每个上下文周期拉取历史，根数按基础周期比例放大并多取 40 根作 warm-up（`max(40, ceil(基础根数 × 基础周期 / 上下文周期) + 40)`）；上下文历史可以早于基础历史、允许缺口、不要求连续。服务只使用满足 `ts + ctx_tf <= entry_ms` 的已收盘 bar；上下文历史必须覆盖最早的基础样本（每个样本每个上下文至少 1 根已收盘 bar），否则返回 400 `missing_context_bars`。直接用 API 调用时需自行保证 warm-up。

### 4.2 验证门

训练前先检查样本数，不足返回 400 `insufficient_data`：

1. 总样本 ≥ 240，训练样本 ≥ 160，验证样本 ≥ 48；
2. 验证段方向准确率 `direction_accuracy` ≥ 0.50；
3. 验证段按模型 `size` 逐样本计算、扣除往返 16bps（2 × (5+3)bps）后的平均收益 `val_net_mean` > 0；
4. 全部指标有限。

`val_net_mean = mean(size × net − |size| × 0.0016)`，是逐样本研究指标，不是组合净值；同一时点多个品种、重叠持有期会让它偏乐观。`trades` 为验证段 `size ≠ 0` 的样本数。

未通过：版本保存为 `rejected`，保留审计，`active` 不变，不能用于交易。通过：新版本成为该 `(timeframe, horizonBars)` 的 active，旧 active 变为 `archived`。手动作业一次只跑一个（并发 409 `mtf_training_busy`），客户端超时 300 秒。

### 4.3 2026-12-17 默认数据结果（多周期上下文）

以下为 **legacy 逐周期 MTF** 的结果，保留用于与统一模型对比；新默认统一模型在同一批数据下为 4h/8h/12h 过门，见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 6.1。

2026-12-17 16:37–16:40 UTC 左右，在真实 Binance 历史、默认 4 品种 × 默认根数、默认训练参数与门槛、3.3 默认上下文下跑出；`H=1`，时间切分最后 20% entry slot 作验证。每个模型都带默认上下文（输入维度 `456 + 8C`）：

| 周期 | 默认上下文 | 输入维度 | 验证样本 | direction_accuracy | val_net_mean | 验证门 |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `3m` | 5m、15m、1h、4h、8h、12h、24h | 512 | 2360 | 0.493644 | −0.00001226 | 未过（dir + net） |
| `5m` | 3m、15m、1h、4h、8h、12h、24h | 512 | 1960 | 0.504592 | −0.00002938 | 未过（net） |
| `15m` | 3m、5m、1h、4h、8h、12h、24h | 512 | 1560 | 0.503205 | −0.00008578 | 未过（net） |
| `1h` | 15m、4h、8h、12h、24h | 496 | 1160 | 0.510345 | −0.00027740 | 未过（net） |
| `4h` | 1h、8h、12h、24h | 488 | 920 | 0.500000 | −0.00031510 | 未过（net） |
| `8h` | 1h、4h、12h、24h | 488 | 760 | 0.532895 | −0.00003653 | 未过（net） |
| `12h` | 1h、4h、8h、24h | 488 | 600 | 0.510000 | +0.00007019 | **通过 → active** |
| `24h` | 4h、8h、12h | 480 | 440 | 0.513636 | −0.00063314 | 未过（net） |

- 该次运行 `active` 只有 `{"12h|1": "ys-mtf-12h-1b-20261217-163941"}`；其余 7 个周期均 `rejected`，不是可交易周期，平台不会为它们产生信号。
- `15m`/`5m`/`8h` 的方向准确率较无上下文基线提升（15m 0.4942→0.5032、5m 0.4893→0.5046、8h 0.5132→0.5329），但 `val_net_mean` 仍为负，扣费后不可交易。`12h` 仍过门，但两项指标都低于基线（0.5317→0.5100、+4.10e−4→+7.02e−5），余量很小；`+0.00007019` 是每个验证样本平均约 +0.7bp，不是组合收益。
- `15m` 的样本为 7804 / 训练 6244 / 验证 1560，`val_loss=0.0501`、输入 512 维；默认参数训练 8.75 秒、拉取历史约 27 秒、请求体 5.76MB（低于 8MB 上限）。`12h` 的 `val_loss=1.0231`、输入 488 维。
- 额外尝试：`5m H=2`、`5m H=3`、`3m H=2` 均 `rejected`；`15m H=2`、`15m H=4`、`8h H=2` 因 Binance 418 限流未完成，不能记为通过或拒绝。
- 连续重训多个周期可能触发 Binance 418 限流；等几分钟再试。一次失败或未完成不改变已有 active。
- 结果来自单次留出段；行情、历史根数与门槛都会影响数值。12h 当前能过门，不代表以后重训仍会通过，也不代表未来收益。

### 4.4 无上下文基线（加入上下文前，2026-12-17）

同一批默认数据的 456 维基础模型（`contexts=[]`，当时平台尚未带上下文）结果如下，只用于对比。旧 12h active 版本已不在当前 registry；当前 active 是 4.3 的带上下文 12h。样本口径 `(tf, H=1)`：

| 周期 | 根数/品种 | 样本 | 训练/验证 | direction_accuracy | val_net_mean | 验证门 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `3m` | 3000 | 11804 | 9444 / 2360 | 0.509322 | −0.00000938 | 未过（net） |
| `5m` | 2500 | 9804 | 7844 / 1960 | 0.489286 | −0.00001717 | 未过（dir + net） |
| `15m` | 2000 | 7804 | 6244 / 1560 | 0.494231 | −0.00009920 | 未过（dir + net） |
| `1h` | 1500 | 5804 | 4644 / 1160 | 0.524138 | −0.00025983 | 未过（net） |
| `4h` | 1200 | 4604 | 3684 / 920 | 0.500000 | −0.00040059 | 未过（net） |
| `8h` | 1000 | 3804 | 3044 / 760 | 0.513158 | −0.00036412 | 未过（net） |
| `12h` | 800 | 3004 | 2404 / 600 | 0.531667 | +0.00041008 | 通过 → active（旧版本） |
| `24h` | 600 | 2204 | 1764 / 440 | 0.520455 | −0.00060738 | 未过（net） |

- 该次运行 active 只有 `{"12h|1": "ys-mtf-12h-1b-20261217-160347"}`（旧版本）；`12h` 验证段 600 样本，`trades=460`，`val_net_sum=+0.24605`，`val_mae_net=0.01750`。
- 同一次 smoke 另用加长历史重跑过 `3m` 6000 根、`5m`/`15m` 5000 根、`1h` 3000 根，以及 `15m` `H=2`（5000 根）、`15m` `H=4`（4000 根），也全部未过门。这些不是默认根数。
- 第 9 节的 12h 纸面 runner 记录来自这一旧基线模型；带上下文的 12h 尚未重跑纸面 runner。

## 5. 实时调度与执行

1. K 线收盘 `B` 后等待 `delaySec`，平台取最近 96 根已收盘基础 K 线，要求至少 48 根、连续，且最后一根结束于 `B` 且 `B` 落在入场网格上。平台同时按 3.3 默认表为每个上下文周期取最近 60 根已收盘 K 线（`ts + ctx_tf <= entry`），每个品种每个上下文至少 2 根；上下文允许缺口。
2. `POST /v1/mtf/forecast` 携带 `bars` 与 `context_bars`。对带上下文的 active 模型，服务按模型 meta 的 `context_timeframes` 取用与排序（请求里的 `contexts` 字段被忽略）；无上下文的旧模型忽略 `context_bars`。返回各品种的 `net/up/down/size/direction` 与顶层 `context_timeframes`（旧模型 `[]`），平台按品种匹配到标的。`skipped` 标记 `missing_bars`、`insufficient_bars`、`gap_in_window`、`symbol_not_trained`、`non_finite_output`、`missing_context`、`insufficient_context` 等。
3. 上下文数据缺失或结构坏 → 该品种 `missing_context`；entry 前已收盘 context bar 少于 2 根 → `insufficient_context`（带 `context_timeframe`、`symbol`、`closed_bars`、`required_closed_bars=2`）。只影响该品种，其他品种继续预测；不会零填上下文后出预测。
4. 有效信号进入原 `composeEntryDecision` / `modelUpdatePolicy`：`long`/`short` 按模型方向；`flat` 平掉该标的且不反手；反向信号先平旧仓，下一 tick 再开新方向；`|size|/0.60`（夹在 0.05–1）作为风险预算折扣，实际手数仍由 D-01 风险内核计算；止损/目标来自预测的 `down`/`up`。
5. 有效信号缺失：`stalePolicy=flatten` 平仓并禁止新开；`hold` 只禁止新开。首次接入、从未收到过有效预测的标的只禁止新开仓。
6. 平台 tick 中的 `frozen`、`blockAll`、组合风控、对账与恢复暂停仍生效；盘面大脑只保留 veto / freeze / trail。
7. 没有 active 模型的 `(timeframe, horizonBars)`：服务返回 409 `no_active_mtf_model`，平台不产生信号，按第 5 条处理。

MTF 的预测与模型走同一个服务进程；平台不读取模型权重，也不把交易所密钥交给模型服务。

## 6. 训练、切换与回退

训练由人或脚本显式触发，没有后台自动替换。

```powershell
# D-01 仓库根目录。默认 12h / 持有 1 根 / 4 品种 / 默认根数
.\scripts\yuanshi-mtf-train.ps1
# 训练其他周期
.\scripts\yuanshi-mtf-train.ps1 -Timeframe 15m -HorizonBars 1
# 指定品种与历史根数；-NoConfigure 表示只训练，不切换 D-01 配置
.\scripts\yuanshi-mtf-train.ps1 -Timeframe 12h -HorizonBars 1 -Symbols BTC,ETH,SOL,BNB -HistoryBars 800 -NoConfigure
# macOS/Linux
./scripts/yuanshi-mtf-train.sh --timeframe 12h --horizon 1 --bars 800
```

- 脚本会启动服务、按 3.3 默认表拉取基础与上下文历史、同步训练，并输出 JSON 摘要：`version`、`status`、`gate`（`passed`、`reasons`、`checks`）、`metrics`、`samples`、`counts`、`contexts`、`contextCounts`、`dataErrors`。`-HistoryBars` 只控制基础周期根数，上下文根数按比例放大。
- 平台训练与实时预测固定使用 3.3 的默认上下文集合；脚本、面板与配置都没有单独选择或关闭上下文的参数。要训练 456 维基础模型，需直接调用服务 `POST /v1/mtf/train` 并在顶层传 `contexts: []`（不传 `context_bars`）。
- 通过验证门：版本成为该 `(timeframe, horizonBars)` 的 active，脚本默认把 D-01 配置切到 `enabled=true, engine=mtf, timeframe, horizonBars, mode=primary`。未通过：退出码 3，版本保存为 `rejected`，`active` 不变，配置不改写。
- 训练失败或未过门时，旧 active 继续有效。`start-yuanshi-paper.ps1` 在该周期已有 active 时直接复用；带 `-ForceTrain` 重训失败时，若已有旧 active 则继续使用旧 active，否则不启动 runner。
- 回退：`POST /v1/mtf/models/{version}/activate` 可切回已归档且通过门的版本（失败过门的版本返回 422 `mtf_gate_not_passed`）。D-01 侧对应 `POST /d01/api/yuanxi/promote`（版本号以 `ys-mtf-` 开头时走 activate），驾驶舱「元始」页模型列表对当前 `(timeframe, horizonBars)` 的 archived 版本提供「回退」按钮。
- MTF 不支持 `reject`；拒绝过的版本无需保留操作，重新训练即可。
- 版本名形如 `ys-mtf-12h-1b-20261217-160347`。模型文件在服务 home 的 `mtf/models/<version>/model-<seed>.pt`，注册表为 `mtf/registry.json`；旧版本保留，可用于 activate。

研究参数（`epochs`、`batch_size`、`lr`、`weight_decay`、`seeds`、`val_fraction`、`min_samples`、`min_train`、`min_val`、`min_direction_accuracy`、`min_val_net`）可经 `POST /d01/api/yuanxi/mtf/train` 的 `options` 覆盖；越界值会被 clamp 并写入训练记录，未知键返回 400。正式比较使用默认门槛。`contexts` 不是 `options` 的成员；D-01 路由不接收自定义 `contexts`，直接调用 `/v1/mtf/train` 时由请求顶层传入。

## 7. 一键脚本与纸面 runner

在 D-01 仓库根目录（PowerShell；执行策略阻止 `.ps1` 时用 `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\...`；macOS/Linux 用同名 `.sh`）：

```powershell
# 只启动模型服务（后台，默认端口 8787）
.\scripts\start-yuanshi.ps1
.\scripts\status-yuanshi.ps1
.\scripts\stop-yuanshi.ps1

# 注意：start-yuanshi-paper.ps1 现默认 Engine=yuanshi、Timeframe=auto（新默认）。
# 跑 legacy 逐周期 MTF 必须显式 -Engine mtf；Timeframe 默认 12h、HorizonBars=1
.\scripts\start-yuanshi-paper.ps1 -Engine mtf -Timeframe 12h -HorizonBars 1
# 指定目标与品种（-Symbols / -HistoryBars / -ForceTrain 在 Engine=mtf 与 yuanshi 下生效）
.\scripts\start-yuanshi-paper.ps1 -Engine mtf -Timeframe 12h -HorizonBars 1 -ProfitPct 2 -LossPct 1 -Hours 24 -MaxTrades 40 -Symbols BTC,ETH
.\scripts\stop-yuanshi-paper.ps1
```

- `start-yuanshi-paper.ps1` 的流程：启动服务 → 若所选 `(timeframe, horizonBars)` 没有 active（或带 `-ForceTrain`）则先训练 → 把 `universe` 设为所选加密永续 → 启动 headless 纸面 runner。不传 `-Symbols` 时训练与交易都用四品种（`BTC/ETH/SOL/BNB`）；传 `-Symbols` 时两者都只用传入品种。脚本会重写 `config.universe`，之后跑普通会话前需要时在配置里改回。**该脚本现默认 `Engine=yuanshi`；legacy MTF 必须加 `-Engine mtf`。**
- 训练与实时刷新会自动带上 3.3 的默认上下文；无需额外参数。训练请求因此比 456 维模式大（15m + 7 个上下文实测约 5.76MB；拉取约 27 秒、训练约 8.75 秒），训练耗时略增；预测时若某个上下文采集失败，该品种会被服务跳过，不会零填。
- 参数：`-Engine yuanshi|mtf|ys|rules`（默认 `yuanshi`；旧值 `unified` 仍接受；`rules` 是经典 D-01 规则、不使用模型预测）、`-Timeframe`（yuanshi 下默认 `auto`；mtf 下默认 `12h`）、`-HorizonBars`、`-ProfitPct`、`-LossPct`、`-Hours`、`-MaxTrades`、`-Symbols`、`-HistoryBars`、`-TickSeconds`、`-ForceTrain`、`-Port`、`-Python`、`-Repo`、`-ServiceHome`。`-Engine ys` 走 8 小时永续模型。`-Symbols`、`-HistoryBars`、`-ForceTrain` 在 `-Engine mtf` 与 `-Engine yuanshi` 时生效；`-TickSeconds` 不传时 runner 按周期取默认 tick。运行回退（模型无信号时 `rules`/`flat`）由 `yuanxi.autoFallback`/`fallbackEngine` 控制，见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。
- 纸面 runner 使用 D-01 同一套 `engine` / `paper` / `risk` 与同一本纸面账本，不是独立账本。它拒绝 `trading.mode=live`（退出码 2）；脚本本身不会把 `trading.mode` 改为 live。实盘仍走 D-01 原流程。
- runner 启动时需要 state 目录的 runtime lock。DSH 中加载着 D-01 量化实例时它持锁，runner 会退出（日志写 `状态目录已被另一个 D-01 实例持有`）；先让 DSH 里的 D-01 量化实例退出（卸载/停用插件或退出 DSH；只停止一轮会话不释放锁），或直接用面板启动纸面会话和训练。
- 止盈、止损、时长、最多笔数只是本轮的停止条件，任意一条触发即停止并写复盘；不保证盈利。
- PID、日志与运行信息在 `<状态根>/state/yuanxi/run/`（默认 `~/.dsh/d01-quant/state/yuanxi/run/`）：`service.pid`、`service.log`、`runner.pid`、`runner.log`、`runner.json`；服务 home 为 `<状态根>/state/yuanxi/service/`。
- `status-yuanshi.ps1` 显示服务/runner 状态、当前 `engine/timeframe/horizonBars/mode`、会话与纸面权益、日志路径；`-Port 8788` 查其他端口。JSON 输出用 `node scripts/yuanshi-control.mjs status --json`（需要 `node` 在 PATH；macOS/Linux 的 `status-yuanshi.sh --json` 也可透传）。`stop-yuanshi.ps1` 与 `stop-yuanshi-paper.ps1` 默认同时停 runner、会话与托管的服务；`-KeepService` 只停 runner。服务若不是脚本启动（无 PID 文件），stop 不会结束它。
- 跨平台入口：`node scripts/yuanshi-control.mjs <start|stop|status|train-unified|train-mtf|start-paper|stop-paper>`。`start-paper` 支持 `--engine`、`--timeframe`、`--horizon`、`--profit`、`--loss`、`--hours`、`--trades`、`--symbols`、`--bars`、`--force-train`、`--mode advisory`、`--tick-seconds`；`train-mtf` 支持 `--timeframe`、`--horizon`、`--bars`、`--symbols`、`--no-configure`。统一模型入口见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)。
- 完整的三步路径、常见问题与重置说明见 [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)。

## 8. 接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /v1/mtf/models` | 全部 MTF 版本与 `active` map（按 `timeframe|horizonBars`）；含 gate、指标与上下文元数据（`context_timeframes`、`context_feature_names`、`context_dim`、`input_dim`、`architecture`、`feature_names`、`feature_count`；上下文模型含 `ctx_mean/ctx_std`） |
| `POST /v1/mtf/train` | `{timeframe, horizon_bars, bars, contexts?, context_bars?, options?}`；同步训练；通过门即成为该 key 的 active，失败为 `rejected` |
| `POST /v1/mtf/forecast` | `{timeframe, horizon_bars, bars, context_bars?}`；按 active 模型 meta 的 `context_timeframes` 取用上下文；只读，不写台账；响应顶层增 `context_timeframes` |
| `POST /v1/mtf/models/{version}/activate` | 回退到已归档的通过版本 |
| `GET /health` | 原字段不变（`mtf_training`、`mtf_active`）；没有新增上下文字段 |
| `GET /d01/api/yuanxi/status` | `engine=mtf` 时返回当前 `(timeframe, horizonBars)` 的预测、active 版本与最近刷新 |
| `POST /d01/api/yuanxi/config` | 可保存 `engine`、`timeframe`、`horizonBars`、`delaySec`、`graceSec`、`historyBars` |
| `POST /d01/api/yuanxi/mtf/train` | 平台拉历史并触发训练；`timeframe`/`horizonBars`/`historyBars`/`symbols`/`options` 可覆盖；平台固定附带 3.3 默认上下文，路由不接受 `contexts` 覆盖 |
| `POST /d01/api/yuanxi/train` | `engine=mtf` 时走同一套 MTF 同步训练；`ys` 时触发 YS 训练作业 |

字段与校验：

- `contexts`（训练）：顶层、有序、去重、取 8 个周期之一；缺省、`null` 或 `[]` 表示无上下文（456 维），行为与旧版一致。顺序决定特征顺序；平台 3.3 默认表不含基础周期本身。`contexts` 不是 `options` 的成员。
- `context_bars`：`{tf: {BTC: [[ts, open, high, low, close, volume, quote, taker_buy_quote], ...], ...}}`，品种键也接受 `BTCUSDT`。训练时多传的周期、品种、行会被忽略；未知或重复品种键 400 `invalid_context_bars`。允许缺口和更早的历史，不要求连续；只用 `ts + ctx_tf <= entry_ms` 的已收盘 bar。forecast 时多传的周期与品种被忽略；该品种缺数据或结构坏 → `missing_context`。
- warm-up：训练侧每个样本每个上下文至少 1 根已收盘 bar；不足 400 `missing_context_bars`（`details` 含 `missing[]`、`missing_count`、`context_timeframes`、`symbols`、`reason`）。forecast 侧每个品种每个上下文在 entry 前需至少 2 根已收盘 bar；不足 skipped `insufficient_context`（`closed_bars`、`required_closed_bars=2`）。
- `feature_digest` 覆盖最终输入：`sha256(concat(base 24×19 float32 小端展平 456, ctx 8C float32))`；`C=0` 与旧 digest 相同。预测项字段仍为原来的 16 个；响应顶层多 `context_timeframes`（旧模型 `[]`）。
- 错误：`invalid_contexts` 400（`contexts` 非数组、未知周期或重复）；`missing_context_bars` 400（`context_bars` 缺失、某周期/品种缺失、空数组，或某个训练样本 entry 前没有已收盘 bar）；`invalid_context_bars` 400（`context_bars` 或某周期非对象、K 线结构/OHLC/时间对齐/递增/taker 非法、未知或重复品种键）。其余不变：`timeframe`/`horizon_bars` 非法或基础 K 线格式错误 400；样本/切分不足 400 `insufficient_data`；并发训练 409 `mtf_training_busy`；无 active 409 `no_active_mtf_model`；非入场边界 400 `not_entry_boundary`；activate 未过门 422；版本不存在 404。验证门失败仍返回 200，`model.status="rejected"`。完整字段见 `yuanxi_service/mtf.py` 与 `yuanxi_service/httpserver.py`。

## 9. 验证记录（2026-12-17 实现，2026-12-18 校验）

| 检查 | 结果 |
| --- | --- |
| 平台模型桥单测 | `node --test "tests/yuanxi-*.test.mjs"` → 102 / 102 通过；其中与本文直接相关的 `tests/yuanxi-mtf.test.mjs` 11 项（含默认上下文表、实时/历史上下文采集、`prepareMtf`、`trainMtf` 等 5 项上下文测试）与 `tests/yuanxi-scripts.test.mjs` 4 项；其余含统一模型 collector 11、UI 10 等 |
| 服务单测 | `python -m unittest discover -s yuanxi_service/tests -p "test_*.py"` → 179 tests OK（121 YS + `yuanxi_service/tests/test_mtf.py` 45：MTF 33 + 上下文 `MtfContext*` 12 + 统一模型 `test_unified.py` 13） |
| 全量回归 | `node --test "tests/*.test.mjs"` → 411 项：410 pass；1 fail 为本机未授予 Windows 符号链接权限的 `import-export` 用例（环境问题，不是本次改动） |
| 真实数据训练（legacy 逐周期 MTF，多周期上下文） | 2026-12-17 16:37–16:40 UTC 左右，真实 Binance 历史、默认根数、4 品种、H=1、3.3 默认上下文：8 个周期仅 `12h|1` 过门并 active（`ys-mtf-12h-1b-20261217-163941`，acc 0.510000、val_net_mean +0.00007019），其余 7 个 `rejected`；15m/5m/8h 方向准确率较基线提升但扣费后仍为负（见 4.3） |
| 统一模型（新默认） | 同一批 2026-12-17 默认数据下，`engine=yuanshi` 的 8 个 profile 中 `4h/8h/12h` 过门并 active（`ys-unified-20261217-171257`）；逐周期 MTF 仅 `12h`。对比、GPU 与缓存见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 第 6、8、9 节 |
| 上下文训练实测 | 15m 默认上下文：请求体 5.76MB（<8MB）、拉取约 27 秒、默认参数训练 8.75 秒、样本 7804 / 训练 6244 / 验证 1560、val_loss 0.0501；额外 5m H=2/H=3、3m H=2 rejected；15m H=2/H=4、8h H=2 因 Binance 418 限流未完成 |
| 真实 12h 纸面 runner（无上下文 12h active） | 隔离状态目录、真实公开行情与 2026-12-17 的 12h active 模型：`engine=mtf, timeframe=12h, horizonBars=1` 的 headless runner 在 tick 2 后持有 `BTCUSDT`、`ETHUSDT` 两笔 long，`strategyIds=["yuanshi"]`；权益 100,000 → 99,952.01（含开仓成本），`failures=0`。该模型 `context_timeframes=[]`，当前 runner 附带默认上下文时它按 meta 忽略 `context_bars` |
| 跨进程 E2E | `node scripts/yuanshi-e2e.mjs` → PASS（`engine=ys` 预测 → 标签 → 训练 → 晋升 → 回退） |

上面的 12h 纸面结果是特定时点的运行记录（信号 `entry` 为 2026-12-17T12:00Z），来自旧的无上下文 12h 基线模型；只说明链路可运行，不构成盈利证据。4.3 的带上下文 12h 当前 active 尚未重跑纸面 runner。`engine=ys` 的 16:00Z smoke 是另一套模型的数据，见 [YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md) 第 9 节。

## 10. 边界

- **本文是 legacy 逐周期 MTF**：新默认统一模型见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)。同一批数据下统一模型 4h/8h/12h 过门，MTF 仅 12h；`yuanshi-mtf-train.ps1` / `train-mtf` / `-Engine mtf` 保留用于对比与回退。
- 周期越短，默认历史越少（`3m` 约 6 天），越容易过拟合；增加历史（`-HistoryBars` / `--bars`）不保证通过验证门。2026-12-17 加长历史重跑仍全部未过。
- 验证门只使用一段历史留出，没有多窗口、多市场阶段的稳定性证明；通过不等于未来收益，也不是实盘准入证明。
- 验证段收益是逐样本研究指标，不是组合净值；同时点多品种与重叠持有期会偏乐观。
- MTF 不做资金费、持仓量、宏观与 ETF 因子；也不写预测台账、不回流训练、不自动训练。
- 上下文只用基础周期与上下文周期的量价摘要，仍不使用资金费、持仓量、宏观与 ETF；上下文历史允许缺口，按数组下标取窗口，缺口处不做插值。
- 训练上下文必须 warm-up 覆盖最早的基础样本（每个样本每个上下文至少 1 根已收盘 bar），否则 400 `missing_context_bars`；forecast 要求每个品种每个上下文在 entry 前至少 2 根已收盘 bar，否则该品种 `insufficient_context`。缺失不零填；只有该品种被跳过，其他品种继续。
- 上下文让训练请求变大：15m + 7 个上下文的实测请求约 5.76MB，低于 8MB 上限；更长历史、更多品种或更多上下文可能超限。平台默认表已按基础周期收敛上下文数量，且没有自定义上下文的脚本/面板开关。
- 2026-12-17 多周期上下文真实数据下仍只有 `12h|1` 过门，且 `direction_accuracy` 0.5100、`val_net_mean` +7.02e−5 都低于无上下文基线，余量很小；15m/5m/8h 方向准确率提升但扣费后仍为负，不可交易。该结果只来自单次留出段，纸面 runner 的旧记录来自无上下文 12h 基线，当前带上下文 12h 尚未重跑纸面。
- 连续重训多个周期可能触发 Binance 418 限流（本次 15m H=2/H=4、8h H=2 未完成）；等几分钟再试，未完成不能记为通过或拒绝。
- 平台 tick 间隔限制执行精度：60 秒 tick 下，`3m`/`5m`/`15m` 最多滞后一个 tick；纸面成交价与标签开盘价可能不同。缩短 tick 需另行配置，默认未改 DSH 面板的 60 秒循环。
- 没有做真实账户下单测试；纸面 runner 只在 `trading.mode=paper` 下工作，实盘由 D-01 原有流程显式开启。
- 2026-11 至 12 的历史研究（`engine=ys`）为负；MTF 是独立的新模型族，单次留出结果不足以支持收益承诺。
