# YUANSHI 多周期（engine=mtf）

> 分支：`feat/yuanshi-integration` · 实现基线：2026-12-17 工作树。
> 首次使用见 [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)；`engine=ys` 见 [YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md)。

`engine=mtf` 是 YUANSHI-MTF 模型族：按 `(timeframe, horizonBars)` 独立训练、验证和激活。它是新的模型族，与原有 43 因子、1 小时 bar、8 小时持有的 `engine=ys`（`ys-perps-0.2.0`）不共享权重；`ys` 的权重与配置不能直接用于 3m/5m/15m/4h/12h/24h。

## 1. 范围

- 支持周期：`3m`、`5m`、`15m`、`1h`、`4h`、`8h`、`12h`、`24h`；`horizonBars` 1–24。每个 `(timeframe, horizonBars)` 有自己的 active 模型。
- 数据源固定为 Binance USDT 永续公开 K 线（`24h` 取 `1d` 日线，UTC 对齐）；即使执行在 OKX，模型输入仍是 Binance 永续 K 线。
- 平台按配置的周期采集、调用服务、按信号执行；账户、杠杆、止损/目标、移动止损、相关性/集中度、对账与恢复暂停仍由 D-01 原有逻辑负责。
- MTF 只用量价因子，不使用资金费、持仓量、宏观与 ETF 数据；标签只含价格收益，资金费由纸面账本或交易所结算处理。这些输入仍属于 `engine=ys` 与盘面大脑。
- MTF 预测不写预测台账，不自动回流训练，没有后台自动训练或自动替换；更新模型靠重新拉历史训练。`ys` 的预测 → 标签 → 挑战者训练链路不受影响。
- 默认配置 `timeframe=12h`、`horizonBars=1`（`engine` 默认仍是 `ys`，需要训练或脚本切到 `mtf`）。**2026-12-17 默认数据下只有 `12h|1` 通过验证门；其余 7 个周期为 `rejected`，没有 active 模型，不是可交易周期。**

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

### 3.2 因子与网络

每根 K 线 19 个因子，24 根连续 K 线构成输入窗口，共 `24 × 19 = 456` 维。滚动窗口按 K 线根数计，不假设周期长度。

| 组 | 因子 |
| --- | --- |
| 收益 | `r1`、`r3`、`r6`、`r12`、`r24`（收盘对数收益） |
| 形态 | `range`（(高−低)/收）、`body`（收/开−1）、`close_pos`（收盘在高低区间中的位置） |
| 量能 | `turnover`（报价额/24 根均值）、`vol_ratio`（成交量/24 根均值）、`taker`（主动买入占比×2−1） |
| 趋势与时钟 | `trend`（收盘/24 根均价−1）、`sin`、`cos`（UTC 日内相位）、`weekend` |
| 品种 | `sym_btc`、`sym_eth`、`sym_sol`、`sym_bnb` 一维指示 |

网络为 `456 → 192 → 96 → 3` 的 MLP（GELU），三 seed（41、42、43）集成。目标 `[net, up, down] / 0.01` 截断 ±12，smooth L1，AdamW；默认 30 epochs、batch 128、lr 8e-4、weight decay 0.005。标准化只用训练集的均值/方差。

`size` 分两步算。第一步，模型输出的 `up`/`down` 先截断到 `[0.0005, 0.25]`。第二步，复用 `perps.ledger.sizes`：`net >= 0` 时 `adverse = clip(down, 0.002, 0.2)`，`net < 0` 时 `adverse = clip(up, 0.002, 0.2)`；`threshold = 0.0016 + 0.15 × adverse`；`size = sign(net) × clip((|net| − threshold) / adverse, 0, 1) × min(0.60, 0.008 / adverse)`。`size = 0` 即空仓。注意 `[0.0005, 0.25]` 是模型 `up/down` 输出的截断区间，`[0.002, 0.2]` 是 `sizes` 内部对 `adverse` 的截断区间，两者不是同一个参数。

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

### 4.2 验证门

训练前先检查样本数，不足返回 400 `insufficient_data`：

1. 总样本 ≥ 240，训练样本 ≥ 160，验证样本 ≥ 48；
2. 验证段方向准确率 `direction_accuracy` ≥ 0.50；
3. 验证段按模型 `size` 逐样本计算、扣除往返 16bps（2 × (5+3)bps）后的平均收益 `val_net_mean` > 0；
4. 全部指标有限。

`val_net_mean = mean(size × net − |size| × 0.0016)`，是逐样本研究指标，不是组合净值；同一时点多个品种、重叠持有期会让它偏乐观。`trades` 为验证段 `size ≠ 0` 的样本数。

未通过：版本保存为 `rejected`，保留审计，`active` 不变，不能用于交易。通过：新版本成为该 `(timeframe, horizonBars)` 的 active，旧 active 变为 `archived`。手动作业一次只跑一个（并发 409 `mtf_training_busy`），客户端超时 300 秒。

### 4.3 2026-12-17 默认数据结果

2026-12-17 16:02–16:05 UTC 在真实 Binance 历史、默认 4 品种 × 默认根数、默认训练参数与门槛下跑出；时间切分最后 20% 的 entry slot 作验证。样本口径为 `(tf, H=1)`：

| 周期 | 根数/品种 | 样本 | 训练/验证 | direction_accuracy | val_net_mean | 验证门 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `3m` | 3000 | 11804 | 9444 / 2360 | 0.509322 | −0.00000938 | 未过（net） |
| `5m` | 2500 | 9804 | 7844 / 1960 | 0.489286 | −0.00001717 | 未过（dir + net） |
| `15m` | 2000 | 7804 | 6244 / 1560 | 0.494231 | −0.00009920 | 未过（dir + net） |
| `1h` | 1500 | 5804 | 4644 / 1160 | 0.524138 | −0.00025983 | 未过（net） |
| `4h` | 1200 | 4604 | 3684 / 920 | 0.500000 | −0.00040059 | 未过（net） |
| `8h` | 1000 | 3804 | 3044 / 760 | 0.513158 | −0.00036412 | 未过（net） |
| `12h` | 800 | 3004 | 2404 / 600 | 0.531667 | +0.00041008 | **通过 → active** |
| `24h` | 600 | 2204 | 1764 / 440 | 0.520455 | −0.00060738 | 未过（net） |

- 该次运行 `active` 只有 `{"12h|1": "ys-mtf-12h-1b-20261217-160347"}`；其余 7 个周期均 `rejected`，不是可交易周期，平台不会为它们产生信号。
- `12h` 的验证段为 600 个样本（150 个时点 × 4 品种），`trades=460`，`val_net_sum=+0.24605`，`val_mae_net=0.01750`。`+0.00041008` 是每个验证样本平均约 +4.1bp，不是组合收益。
- 同一次 smoke 另用加长历史重跑过 `3m` 6000 根、`5m`/`15m` 5000 根、`1h` 3000 根，以及 `15m` `H=2`（5000 根）、`15m` `H=4`（4000 根），也全部未过门。这些不是默认根数。
- 结果来自单次留出段；行情、历史根数与门槛都会影响数值。12h 当前能过门，不代表以后重训仍会通过，也不代表未来收益。

## 5. 实时调度与执行

1. K 线收盘 `B` 后等待 `delaySec`，平台取最近 96 根已收盘 K 线，要求至少 48 根、连续，且最后一根结束于 `B` 且 `B` 落在入场网格上。
2. `POST /v1/mtf/forecast` 返回各品种的 `net/up/down/size/direction`；平台按品种匹配到标的。`skipped` 标记 `missing_bars`、`insufficient_bars`、`gap_in_window`、`symbol_not_trained`、`non_finite_output` 等。
3. 有效信号进入原 `composeEntryDecision` / `modelUpdatePolicy`：`long`/`short` 按模型方向；`flat` 平掉该标的且不反手；反向信号先平旧仓，下一 tick 再开新方向；`|size|/0.60`（夹在 0.05–1）作为风险预算折扣，实际手数仍由 D-01 风险内核计算；止损/目标来自预测的 `down`/`up`。
4. 有效信号缺失：`stalePolicy=flatten` 平仓并禁止新开；`hold` 只禁止新开。首次接入、从未收到过有效预测的标的只禁止新开仓。
5. 平台 tick 中的 `frozen`、`blockAll`、组合风控、对账与恢复暂停仍生效；盘面大脑只保留 veto / freeze / trail。
6. 没有 active 模型的 `(timeframe, horizonBars)`：服务返回 409 `no_active_mtf_model`，平台不产生信号，按第 4 条处理。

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

- 脚本会启动服务、拉取历史、同步训练，并输出 JSON 摘要：`version`、`status`、`gate`（`passed`、`reasons`、`checks`）、`metrics`、`samples`、`counts`、`dataErrors`。
- 通过验证门：版本成为该 `(timeframe, horizonBars)` 的 active，脚本默认把 D-01 配置切到 `enabled=true, engine=mtf, timeframe, horizonBars, mode=primary`。未通过：退出码 3，版本保存为 `rejected`，`active` 不变，配置不改写。
- 训练失败或未过门时，旧 active 继续有效。`start-yuanshi-paper.ps1` 在该周期已有 active 时直接复用；带 `-ForceTrain` 重训失败时，若已有旧 active 则继续使用旧 active，否则不启动 runner。
- 回退：`POST /v1/mtf/models/{version}/activate` 可切回已归档且通过门的版本（失败过门的版本返回 422 `mtf_gate_not_passed`）。D-01 侧对应 `POST /d01/api/yuanxi/promote`（版本号以 `ys-mtf-` 开头时走 activate），驾驶舱「元始」页模型列表对当前 `(timeframe, horizonBars)` 的 archived 版本提供「回退」按钮。
- MTF 不支持 `reject`；拒绝过的版本无需保留操作，重新训练即可。
- 版本名形如 `ys-mtf-12h-1b-20261217-160347`。模型文件在服务 home 的 `mtf/models/<version>/model-<seed>.pt`，注册表为 `mtf/registry.json`；旧版本保留，可用于 activate。

研究参数（`epochs`、`batch_size`、`lr`、`weight_decay`、`seeds`、`val_fraction`、`min_samples`、`min_train`、`min_val`、`min_direction_accuracy`、`min_val_net`）可经 `POST /d01/api/yuanxi/mtf/train` 的 `options` 覆盖；越界值会被 clamp 并写入训练记录，未知键返回 400。正式比较使用默认门槛。

## 7. 一键脚本与纸面 runner

在 D-01 仓库根目录（PowerShell；执行策略阻止 `.ps1` 时用 `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\...`；macOS/Linux 用同名 `.sh`）：

```powershell
# 只启动模型服务（后台，默认端口 8787）
.\scripts\start-yuanshi.ps1
.\scripts\status-yuanshi.ps1
.\scripts\stop-yuanshi.ps1

# 模型服务 + 多周期纸面 runner；默认 Engine=mtf Timeframe=12h HorizonBars=1
# 默认目标 +2% / -1% / 24 小时 / 最多 40 笔
.\scripts\start-yuanshi-paper.ps1
# 指定周期、目标与品种
.\scripts\start-yuanshi-paper.ps1 -Timeframe 12h -HorizonBars 1 -ProfitPct 2 -LossPct 1 -Hours 24 -MaxTrades 40 -Symbols BTC,ETH
.\scripts\stop-yuanshi-paper.ps1
```

- `start-yuanshi-paper.ps1` 的流程：启动服务 → 若所选 `(timeframe, horizonBars)` 没有 active（或带 `-ForceTrain`）则先训练 → 把 `universe` 设为所选加密永续 → 启动 headless 纸面 runner。不传 `-Symbols` 时训练与交易都用四品种（`BTC/ETH/SOL/BNB`）；传 `-Symbols` 时两者都只用传入品种。脚本会重写 `config.universe`，之后跑普通会话前需要时在配置里改回。
- 参数：`-Engine mtf|ys`（默认 `mtf`）、`-Timeframe`、`-HorizonBars`、`-ProfitPct`、`-LossPct`、`-Hours`、`-MaxTrades`、`-Symbols`、`-HistoryBars`、`-TickSeconds`、`-ForceTrain`、`-Port`、`-Python`、`-Repo`、`-ServiceHome`。`-Engine ys` 走 8 小时永续模型；`-Symbols`、`-HistoryBars`、`-ForceTrain` 只在 `-Engine mtf` 时生效；`-TickSeconds` 不传时 runner 按周期取默认 tick。
- 纸面 runner 使用 D-01 同一套 `engine` / `paper` / `risk` 与同一本纸面账本，不是独立账本。它拒绝 `trading.mode=live`（退出码 2）；脚本本身不会把 `trading.mode` 改为 live。实盘仍走 D-01 原流程。
- runner 启动时需要 state 目录的 runtime lock。DSH 中加载着 D-01 量化实例时它持锁，runner 会退出（日志写 `状态目录已被另一个 D-01 实例持有`）；先让 DSH 里的 D-01 量化实例退出（卸载/停用插件或退出 DSH；只停止一轮会话不释放锁），或直接用面板启动纸面会话和训练。
- 止盈、止损、时长、最多笔数只是本轮的停止条件，任意一条触发即停止并写复盘；不保证盈利。
- PID、日志与运行信息在 `<状态根>/state/yuanxi/run/`（默认 `~/.dsh/d01-quant/state/yuanxi/run/`）：`service.pid`、`service.log`、`runner.pid`、`runner.log`、`runner.json`；服务 home 为 `<状态根>/state/yuanxi/service/`。
- `status-yuanshi.ps1` 显示服务/runner 状态、当前 `engine/timeframe/horizonBars/mode`、会话与纸面权益、日志路径；`-Port 8788` 查其他端口。JSON 输出用 `node scripts/yuanshi-control.mjs status --json`（需要 `node` 在 PATH；macOS/Linux 的 `status-yuanshi.sh --json` 也可透传）。`stop-yuanshi.ps1` 与 `stop-yuanshi-paper.ps1` 默认同时停 runner、会话与托管的服务；`-KeepService` 只停 runner。服务若不是脚本启动（无 PID 文件），stop 不会结束它。
- 跨平台入口：`node scripts/yuanshi-control.mjs <start|stop|status|train-mtf|start-paper|stop-paper>`。`start-paper` 支持 `--engine`、`--timeframe`、`--horizon`、`--profit`、`--loss`、`--hours`、`--trades`、`--symbols`、`--bars`、`--force-train`、`--mode advisory`、`--tick-seconds`；`train-mtf` 支持 `--timeframe`、`--horizon`、`--bars`、`--symbols`、`--no-configure`。
- 完整的三步路径、常见问题与重置说明见 [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)。

## 8. 接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /v1/mtf/models` | 全部 MTF 版本与 `active` map（按 `timeframe|horizonBars`）；含 gate/指标 |
| `POST /v1/mtf/train` | 用请求里的历史 K 线同步训练；通过门即成为该 key 的 active，失败为 `rejected` |
| `POST /v1/mtf/forecast` | 用当前 active 模型对一批已收盘 K 线出预测；只读，不写台账 |
| `POST /v1/mtf/models/{version}/activate` | 回退到已归档的通过版本 |
| `GET /health` | 原字段不变；新增 `mtf_training`（bool）、`mtf_active`（int） |
| `GET /d01/api/yuanxi/status` | `engine=mtf` 时返回当前 `(timeframe, horizonBars)` 的预测、active 版本与最近刷新 |
| `POST /d01/api/yuanxi/config` | 可保存 `engine`、`timeframe`、`horizonBars`、`delaySec`、`graceSec`、`historyBars` |
| `POST /d01/api/yuanxi/mtf/train` | 平台拉历史并触发训练；`timeframe`/`horizonBars`/`historyBars`/`symbols`/`options` 可覆盖 |
| `POST /d01/api/yuanxi/train` | `engine=mtf` 时走同一套 MTF 同步训练；`ys` 时触发 YS 训练作业 |

错误：`timeframe`/`horizon_bars` 非法或 K 线格式错误 400；样本/切分不足 400 `insufficient_data`；并发训练 409 `mtf_training_busy`；无 active 409 `no_active_mtf_model`；非入场边界 400 `not_entry_boundary`；activate 未过门 422；版本不存在 404。验证门失败仍返回 200，`model.status="rejected"`。完整字段见 `yuanxi_service/mtf.py` 与 `yuanxi_service/httpserver.py`。

## 9. 验证记录（2026-12-17 实现，2026-12-18 校验）

| 检查 | 结果 |
| --- | --- |
| 平台模型桥单测 | `node --test "tests/yuanxi-*.test.mjs"` → 82 / 82 通过；其中 `tests/yuanxi-mtf.test.mjs` 6 项覆盖周期网格、实时拉取、调度与配置校验，`tests/yuanxi-scripts.test.mjs` 4 项检查一键脚本与快速开始文档 |
| 服务单测 | `python -m unittest discover -s yuanxi_service/tests -p "test_*.py"` → 154 tests OK（新增 `yuanxi_service/tests/test_mtf.py` 33 项，含真实 artifacts 与合成训练） |
| 全量回归 | `node --test "tests/*.test.mjs"` → 391 项：390 pass；1 fail 为本机未授予 Windows 符号链接权限的 `import-export` 用例（环境问题，不是本次改动） |
| 真实数据训练 | 默认历史下 8 个周期全部跑完，仅 `12h|1` 过门并 active；其余 `rejected`（见 4.3） |
| 真实 12h 纸面 runner | 隔离状态目录、真实公开行情与真实 12h active 模型：`engine=mtf, timeframe=12h, horizonBars=1` 的 headless runner 在 tick 2 后持有 `BTCUSDT`、`ETHUSDT` 两笔 long，`strategyIds=["yuanshi"]`；权益 100,000 → 99,952.01（含开仓成本），`failures=0` |
| 跨进程 E2E | `node scripts/yuanshi-e2e.mjs` → PASS（`engine=ys` 预测 → 标签 → 训练 → 晋升 → 回退） |

上面的 12h 纸面结果是特定时点的运行记录（信号 `entry` 为 2026-12-17T12:00Z），只说明链路可运行；不构成盈利证据。`engine=ys` 的 16:00Z smoke 是另一套模型的数据，见 [YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md) 第 9 节。

## 10. 边界

- 周期越短，默认历史越少（`3m` 约 6 天），越容易过拟合；增加历史（`-HistoryBars` / `--bars`）不保证通过验证门。2026-12-17 加长历史重跑仍全部未过。
- 验证门只使用一段历史留出，没有多窗口、多市场阶段的稳定性证明；通过不等于未来收益，也不是实盘准入证明。
- 验证段收益是逐样本研究指标，不是组合净值；同时点多品种与重叠持有期会偏乐观。
- MTF 不做资金费、持仓量、宏观与 ETF 因子；也不写预测台账、不回流训练、不自动训练。
- 平台 tick 间隔限制执行精度：60 秒 tick 下，`3m`/`5m`/`15m` 最多滞后一个 tick；纸面成交价与标签开盘价可能不同。缩短 tick 需另行配置，默认未改 DSH 面板的 60 秒循环。
- 没有做真实账户下单测试；纸面 runner 只在 `trading.mode=paper` 下工作，实盘由 D-01 原有流程显式开启。
- 2026-11 至 12 的历史研究（`engine=ys`）为负；MTF 是独立的新模型族，单次留出结果不足以支持收益承诺。
