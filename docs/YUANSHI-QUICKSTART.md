# YUANSHI 快速开始

> 分支：`feat/yuanshi-integration` · 2026-12-17 实现基线（2026-12-18 校验）。
> 适用：第一次在 D-01 上启动 YUANSHI 模型服务、跑多周期（默认 `12h`）或 `ys` 8 小时模型的纸面会话。

环境就绪时，按下面的三步可在 5–10 分钟内跑起来。本文只覆盖纸面与观察；脚本不会把 `trading.mode` 改成 `live`，纸面 runner 在 live 模式直接拒绝。止盈、止损、时长、最多笔数只是本轮的停止条件，不保证盈利。模型说明见 [YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md)（`engine=ys`）与 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)（`engine=mtf`）。

## 前置

| 项目 | 要求 |
| --- | --- |
| 仓库 | `d01-cockpit-quant` 与 `Project-YUANSHI` 放在同一父目录（默认按此自动发现） |
| Python | 3.12；`numpy` 与 `torch`（CPU 即可）。在 `Project-YUANSHI` 根目录执行 `python -m pip install -r requirements-service.txt` |
| Node | ≥ 22.5（D-01 Host 使用 `node:sqlite`） |
| 网络 | 首次训练与多周期调度要访问 Binance 合约公开 K 线 `fapi.binance.com`；需要代理时按 D-01 的代理变量设置（见 README「网络与代理」） |
| DSH | 用面板观察时需要 DSH 1.x；不装 DSH 也能用无头纸面 runner |
| 状态目录 | 状态根默认 `~/.dsh/d01-quant`（可用 `D01_STATE_DIR` 改）；服务 home 在 `<状态根>/state/yuanxi/service`，PID 与日志在 `<状态根>/state/yuanxi/run` |

两点说明：

- **PowerShell 执行策略**：直接运行 `.ps1` 被阻止时，改用
  `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-yuanshi-paper.ps1`（其他脚本同理）。macOS/Linux 用同名 `.sh` 脚本。
- **runtime lock**：纸面 runner 启动时要独占 state 目录的写锁。DSH 里加载着 D-01 量化时它已持锁，runner 会退出并在 `runner.log` 写 `状态目录已被另一个 D-01 实例持有（pid …）；先停止 DSH 面板中的量化实例`。要么先让 DSH 里的 D-01 量化实例退出（卸载/停用插件或退出 DSH；只停止一轮会话不释放插件持有的锁）再跑 runner，要么不用 runner，直接在 DSH 面板里训练和启动纸面会话（同一套 `engine` / `paper` / `risk` 与同一本纸面账本）。runner 起来后再打开 DSH 面板，D-01 以只读实例加载，可查看状态。

## 第一步：启动模型服务

在 `d01-cockpit-quant` 仓库根目录：

```powershell
.\scripts\start-yuanshi.ps1
```

- 后台启动 `yuanxi_service`，默认 `http://127.0.0.1:8787`；脚本等到 `/health` 通过后返回，并把本地 `baseUrl` 写回 `yuanxi` 配置。首次启动会把仓库 `artifacts/perps/model-{41,42,43}.pt` 导入为 `ys-perps-0.2.0`（`engine=ys` 的 active）。
- 服务默认自动训练 `ys` 挑战者（`auto_train=true`），默认不自动晋升（`auto_promote=false`）。`-NoAutoTrain` 关闭自动训练；`-AutoPromote` 才会开启自动晋升（默认关闭）。
- 调试时用 `.\scripts\start-yuanshi.ps1 -Foreground`，日志直接输出到终端。`-Port 8788` 改端口（默认 8787；`YUANXI_PORT` 同效）。

```powershell
.\scripts\status-yuanshi.ps1          # 服务/runner/配置/会话/纸面/日志路径；-Port 8788 查其他端口
# 需要 JSON 时走 Node 入口（PS 包装脚本不透传 --json；node 需在 PATH 上）
node scripts\yuanshi-control.mjs status --json
```

脚本会自行查找 Python 与仓库；需要指定时用 `-Python`、`-Repo`、`-ServiceHome`（或环境变量 `YUANSHI_PYTHON`、`YUANSHI_REPO`、`YUANSHI_SERVICE_HOME`）。PowerShell 包装脚本会自动查找 Node（含 DSH 自带运行时和 `Program Files\nodejs`）；直连 `node scripts\...` 时需 `node` 在 PATH，或把 `YUANSHI_NODE` 指向的 node 完整路径用于调用。

## 第二步：训练或选择周期

`engine=ys` 的 8 小时模型在服务首次启动时已就绪，不需要训练。多周期 `engine=mtf` 的每个 `(timeframe, horizonBars)` 都要单独训练出 active 模型；**默认推荐 `12h`、持有 1 根**。

```powershell
# 训练 12h、持有 1 根、4 品种 × 800 根（默认值；自动附带默认上下文）；通过即成为 12h|1 的 active
.\scripts\yuanshi-mtf-train.ps1
# 等价写法
node scripts\yuanshi-control.mjs train-mtf --timeframe 12h --horizon 1
# 其他周期或指定品种、历史根数
.\scripts\yuanshi-mtf-train.ps1 -Timeframe 15m -HorizonBars 1 -Symbols BTC,ETH -HistoryBars 2000
```

- 训练是同步的，服务一次只跑一个；脚本最后打印 JSON 摘要，重点看 `status`、`gate.checks`、`metrics`、`samples`，以及 `contexts`、`contextCounts`（本次附带的上下文周期与根数）。
- 退出码 `0`：通过验证门，版本成为该 `(timeframe, horizonBars)` 的 active；脚本默认把 D-01 配置切到 `engine=mtf`、`timeframe`、`horizonBars`（`-NoConfigure` 可只训练不切换）。
- 退出码 `3`：验证门未通过，版本保存为 `rejected`，不会用于交易，`active` 与 D-01 配置都不改。看 `gate.reasons` 与 `gate.checks`：`direction_accuracy` 要求 ≥ 0.50，`val_net_mean` 要求 > 0（逐样本、扣往返 16bps）。
- 训练未过门或失败时，旧 active 继续有效。更换周期必须让目标周期有 active；只改配置指向没有 active 的周期，不会产生信号（服务返回 409 `no_active_mtf_model`）。

`2026-12-17` 用默认数据、默认多周期上下文训练的结果：**只有 `12h|1` 通过验证门**（`direction_accuracy≈0.5100`，`val_net_mean≈+7.0e-5`，版本 `ys-mtf-12h-1b-20261217-163941`）；`3m/5m/15m/1h/4h/8h/24h` 均未过门，版本为 `rejected`，不是可交易周期。`15m`/`5m`/`8h` 的方向准确率比无上下文基线提升（约 0.5032、0.5046、0.5329），但扣费后 `val_net_mean` 仍为负（15m≈-8.6e-5、5m≈-2.9e-5、8h≈-3.7e-5）。该结果来自单次留出段；12h 的过门余量很小，重训和行情变化都会改变数值，不要把它当作盈利依据。

平台训练/预测会自动附带默认多周期上下文（基础周期之外再取若干上下文周期，见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md) 3.3、4.3）。**无上下文基线（加入前）同样只有 `12h|1` 过门**（`direction_accuracy≈0.5317`、`val_net_mean≈+4.1e-4`）；旧 12h active 已不在当前 registry，当前 active 是带上下文的新版 12h。旧的 12h 纸面 runner 记录来自无上下文基线；带上下文的新 12h 尚未重跑纸面 runner。连续重训多个周期可能触发 Binance 418 限流（本次 15m H=2/H=4、8h H=2 未完成），等几分钟再试。

查看已有模型与门禁指标：

```powershell
# 全部 MTF 版本与 active map（含 gate 与 metrics）
Invoke-RestMethod http://127.0.0.1:8787/v1/mtf/models | ConvertTo-Json -Depth 8
```

也可以看 DSH 驾驶舱顶部「元始」页：模型列表显示当前配置的 `(timeframe, horizonBars)` 的版本、gate 与指标，archived 版本可点「回退」。页面的「启动训练」按当前配置的 `engine/timeframe/horizonBars` 触发；改周期用上面的训练脚本，或 `POST /d01/api/yuanxi/config` 传 `engine`、`timeframe`、`horizonBars`。

## 第三步：启动纸面 runner 或面板观察

```powershell
# 默认：Engine=mtf Timeframe=12h HorizonBars=1，目标 +2% / -1% / 24 小时 / 最多 40 笔
.\scripts\start-yuanshi-paper.ps1
# 指定目标、周期与品种（示例）
.\scripts\start-yuanshi-paper.ps1 -Timeframe 12h -HorizonBars 1 -ProfitPct 2 -LossPct 1 -Hours 24 -MaxTrades 40 -Symbols BTC,ETH
# 用 8 小时永续模型
.\scripts\start-yuanshi-paper.ps1 -Engine ys
```

脚本按顺序做四件事：启动服务 → 若所选 `(timeframe, horizonBars)` 没有 active（或带 `-ForceTrain`）先训练 → 把 `universe` 设为所选加密永续 → 启动无头纸面 runner。其他参数：`-HistoryBars`、`-TickSeconds`、`-Port`、`-Python`、`-Repo`、`-ServiceHome`。

- 不传 `-Symbols`：训练与交易都用四个品种 `BTCUSDT/ETHUSDT/SOLUSDT/BNBUSDT`（默认根数），`universe` 被设为这四个。
- `-Symbols BTC,ETH`：训练与 `universe` 都只用这两个品种。`-Symbols`、`-HistoryBars`、`-ForceTrain` 只在 `-Engine mtf` 时生效。
- 脚本会重写 `config.universe` 为所选加密永续；之后在面板跑普通会话前若需要原来的股票等标的，要在配置里改回。
- `-TickSeconds`（可选，>0 时生效，runner 侧限制 5–300）：覆盖 runner 的默认 tick。默认按周期：`3m`/`5m` 15 秒、`15m` 20 秒、`1h` 45 秒、其余 60 秒。
- 训练与实时刷新会自动附带默认上下文，无需额外参数。`-HistoryBars` 只控制基础周期根数，上下文根数按周期比例放大并多取 warm-up（见多周期文档 4.1）；训练请求比 456 维模式大，耗时略增。平台没有单独选择或关闭上下文的脚本/面板开关。

- 目标只是本轮停止条件：任意一条触发即停会话并写复盘；不保证盈利。
- `trading.mode=live` 时脚本直接拒绝，不会启动 runner，也不会把模式改成 live。
- runner 使用 D-01 同一套 `engine` / `paper` / `risk` 和同一本纸面账本；不是独立的 YUANSHI 账本。
- 日志在 `<状态根>/state/yuanxi/run/runner.log`，每行一条 JSON（`session-started`、`tick`、`session-ended` 等）；`runner.json` 记录引擎、周期与目标。
- 观察方式：
  - DSH 驾驶舱顶部「元始」页：服务健康、active 版本、当前预测（方向、size、有效期）、模型版本与 gate；「量化」页：本轮权益、持仓、流水。runner 已持锁时 DSH 是只读实例，可查看状态，不能写配置或启动第二个会话。
  - 命令行：`.\scripts\status-yuanshi.ps1` 查看服务/runner/配置/会话/权益/持仓/日志路径。
  - 接口：`GET /d01/api/yuanxi/status`、`GET /v1/mtf/models`。

## 停止

```powershell
.\scripts\stop-yuanshi-paper.ps1              # 停 runner 与会话，并停托管服务
.\scripts\stop-yuanshi-paper.ps1 -KeepService # 只停 runner 与会话，保留服务
.\scripts\stop-yuanshi.ps1                    # 同上（停 runner 与服务）
.\scripts\stop-yuanshi.ps1 -KeepService       # 只停 runner
```

- `stop-yuanshi.ps1` 与 `stop-yuanshi-paper.ps1` 默认都会同时停 runner、纸面会话和脚本托管（有 PID 文件）的服务；`-KeepService` 只停 runner。
- 服务不是脚本启动（没有 `service.pid`）时，stop 不会结束它；按提示手动结束进程。
- 会话停止后写复盘；已产生的成交与权益保留在纸面账本和归档里。

## 状态、日志与 PID

默认状态根 `~/.dsh/d01-quant`（`D01_STATE_DIR` 可改）：

| 路径 | 内容 |
| --- | --- |
| `<状态根>/state/yuanxi/run/service.pid`、`service.log` | 脚本托管的模型服务 PID 与日志 |
| `<状态根>/state/yuanxi/run/runner.pid`、`runner.log`、`runner.json` | 纸面 runner 的 PID、JSON 行日志、引擎/周期/目标 |
| `<状态根>/state/yuanxi/service/` | 服务 home，默认值为 `YUANSHI_SERVICE_HOME` 未设置时：YS 的 `registry.json`、`models/`、`predictions.jsonl`、`samples.jsonl`、`jobs/`；MTF 的 `mtf/registry.json`、`mtf/models/` |
| `<状态根>/state/yuanxi/mtf-state.json` | D-01 侧 MTF 本地预测缓存（最近刷新、预测） |
| `<状态根>/state/paper.json`、`archive/` | D-01 纸面账本与本轮归档；runner 与面板共用 |

`status-yuanshi.ps1` 会打印当前实际日志路径；状态根等完整路径见 `node scripts/yuanshi-control.mjs status --json` 的 `paths`。换状态目录时，启动脚本与 DSH 进程要使用同一个 `D01_STATE_DIR`；只在终端里改，DSH 仍会读默认目录。

## 常见问题

**找不到 Python、torch 或 numpy**

- 先安装：在 `Project-YUANSHI` 根目录 `python -m pip install -r requirements-service.txt`（CPU 版 torch 与 numpy）。
- 用 `-Python C:\path\to\python.exe` 或 `YUANSHI_PYTHON` 指定解释器；脚本先找 `YUANSHI_PYTHON`，再找 harness / 工作区 / 仓库的 `.venv`，最后用 PATH 上的 `python3` / `python` 做 `import torch, numpy` 探测。
- 找不到 Node 时设置 `YUANSHI_NODE`；PowerShell 包装脚本会自动查找 DSH 自带运行时和 `Program Files\nodejs\node.exe`。`node scripts\...` 直接调用时要求 `node` 在 PATH 上。

**提示找不到 Project-YUANSHI**

两个仓库放在同一父目录（`<父目录>/d01-cockpit-quant`、`<父目录>/Project-YUANSHI`），或设置 `-Repo` / `YUANSHI_REPO` 指向 Project-YUANSHI 根目录（需含 `yuanxi_service/__main__.py`）。

**验证门失败（退出码 3）**

- 看脚本输出的 `gate.reasons`、`gate.checks` 与 `metrics`；未过门版本是 `rejected`，不会用于交易。
- 可加大 `-HistoryBars`（或 `--bars`）后重训，或调整周期/持有期；不保证能过。2026-12-17 默认上下文下仍只有 `12h|1` 过门；无上下文基线中加长历史重跑的 3m/5m/15m/1h 与 15m 的 H=2/H=4 也均未过。连续重训多个周期可能触发 Binance 418 限流，等几分钟再试。
- 训练接口的 `options` 可改门槛与训练参数，属研究用途；正式比较仍以默认门槛为准。
- 已有 active 时重训失败不会替换它；`start-yuanshi-paper.ps1 -ForceTrain` 在重训失败但有旧 active 时会继续用旧 active。

**端口被占用**

用 `-Port 8788`（或 `YUANXI_PORT=8788`）重启服务与 runner 脚本；启动脚本会把新端口写回 `yuanxi.baseUrl`。默认端口上已有健康的本服务时，`start-yuanshi.ps1` 会直接复用并提示。若被其他程序占用，启动会在健康检查超时后失败，先看 `service.log`。

**runner 起不来或没有信号**

- 看 `runner.log` 的首条 `fatal`：`trading.mode=live`、`yuanxi.enabled=false` 或 `状态目录已被另一个 D-01 实例持有`。
- 锁冲突：先让 DSH 的 D-01 量化实例退出（卸载/停用插件或退出 DSH），或不用 runner 改走面板。
- 没有信号：确认所选 `(timeframe, horizonBars)` 有 active 模型，且 `universe` 含 `BTCUSDT/ETHUSDT/SOLUSDT/BNBUSDT` 中被模型训练过的品种。`engine=ys` 只在 UTC 00/08/16 的预窗口刷新，启动后未到窗口时保持空仓。
- 上下文缺失：训练时上下文历史没覆盖最早样本（warm-up 不足）会返回 400 `missing_context_bars`；预测时某品种的上下文缺失或 entry 前已收盘 bar 不足，只会跳过该品种（`missing_context` / `insufficient_context`），不会零填后出预测。平台会自动拉取并 warm-up；直接调用服务 API 时才需要自己保证。
- 训练/刷新失败会写 `service.log` 与 `runner.log`，服务端错误也可从「元始」页的最近错误看到。

**切换周期或重训**

- `.\scripts\yuanshi-mtf-train.ps1 -Timeframe <tf> -HorizonBars <H>` 训练并切换；`-ForceTrain` 强制重训；`-NoConfigure` 只训练。
- 平台训练/预测固定使用默认上下文集合；`contexts` 不是训练 `options` 的成员，也没有脚本/面板开关。要训练 456 维基础模型，直接调用 `POST /v1/mtf/train` 并在顶层传 `contexts: []`（不传 `context_bars`）。
- 已归档且通过门的版本可在「元始」页模型列表点「回退」，或 `POST /v1/mtf/models/{version}/activate`（D-01 侧 `POST /d01/api/yuanxi/promote` 传入 `ys-mtf-*` 版本）。
- MTF 不自动训练、不写预测台账、不回流训练；`ys` 的自动训练与样本回流不受影响。

**状态目录与纸面账本**

- runner 与面板共用 D-01 纸面账本 `<状态根>/state/paper.json`，期望权益、持仓、成交与普通纸面会话一致。
- 纸面权益约 10 万 U 起（D-01 默认本金），盈亏按 D-01 的费率/滑点/资金费口径记账，不是模型验证段的 `val_net_mean`。

**重置或删除纸面数据（谨慎）**

1. 先 `stop-yuanshi-paper.ps1` 停掉 runner、会话与托管服务；确认没有运行中的会话或待处理订单。
2. 纸面账本走 D-01 现有接口 `POST /d01/api/reset`。该接口在会话运行、实盘或存在待处理订单时拒绝；它重置纸面账本，不清 `archive/`，也不清 `state/yuanxi/` 下的服务目录与 MTF 本地缓存。不要手改或手删 `paper.json`。
3. 需要清模型或服务状态时，先停止服务并备份 `<状态根>/state/yuanxi/service`。删除其中 `mtf/` 只影响 MTF 模型与注册表；删除整个 service home 会同时丢掉 YS 的 active、预测/样本/训练记录与 MTF 模型。重启后 YS 会从仓库 `artifacts/perps` 重新导入 `ys-perps-0.2.0`，MTF 需重新训练。`<状态根>/state/yuanxi/mtf-state.json` 只是本地预测缓存，停 runner 后可丢弃，但它不会修复模型或门禁问题。
4. 换一个干净的状态根可同时隔离纸面账本、服务、锁与缓存：新开终端设置 `D01_STATE_DIR=<新目录>` 再运行脚本；不要在旧 runner 仍在运行时切换。
