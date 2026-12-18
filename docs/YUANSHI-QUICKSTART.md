# YUANSHI 快速开始

> 分支：`feat/yuanshi-integration` · 2026-12-17 实现基线；2026-12-18 统一模型、GPU、缓存与 Windows 应用校验。
> 适用：第一次在 D-01 上启动 YUANSHI 模型服务、训练统一模型、运行纸面会话。出厂默认 `engine=yuanshi`（旧值 `engine=unified` 仍可读，归一化为 `yuanshi`；**1.0.57 当前主 config 已切 `engine=macro`**）；逐周期 `engine=mtf` 与 `engine=ys` 是 legacy；`engine=rules` 是经典规则策略。无 GPU、macOS、规则引擎与运行回退见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)；发版与安装版见 [RELEASING.md](RELEASING.md)、[RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)。

环境就绪时，按下面的三步可在 5–10 分钟内跑起来（首次统一训练约 60 秒，之后命中缓存约 30 秒）。本文只覆盖纸面与观察；脚本不会把 `trading.mode` 改成 `live`，纸面 runner 在 live 模式直接拒绝。止盈、止损、时长、最多笔数只是本轮的停止条件，不保证盈利。模型说明见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)（统一模型，默认）、[YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)（legacy 逐周期 MTF）、[YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md)（legacy `ys` 8 小时模型）；Windows 步骤见 [WINDOWS-APP.md](WINDOWS-APP.md)；演示见 [YUANSHI-DEMO.md](YUANSHI-DEMO.md)。

## 前置

| 项目 | 要求 |
| --- | --- |
| 仓库 | `d01-cockpit-quant` 与 `Project-YUANSHI` 放在同一父目录（默认按此自动发现） |
| Python | 3.12；`numpy` 与 `torch`。GPU 用 CUDA 版 torch（本机为 `torch 2.6.0+cu124`，`requirements-gpu.txt`）；CPU 版也可运行，统一模型会回退 CPU（较慢） |
| GPU（可选） | 统一模型默认优先 CUDA，不可用时回退 CPU；本次只在 RTX 4060 Ti + `torch 2.6.0+cu124` 上验证，其它显卡/驱动未验证 |
| Node | ≥ 22.5（D-01 Host 使用 `node:sqlite`） |
| 网络 | 统一训练首次要抓 32 条 Binance 合约公开 K 线序列（约 30–40 秒，可能触发 418 限流）；需要代理时按 D-01 的代理变量设置（见 README「网络与代理」） |
| DSH / Windows | DSH 1.x 或 Windows 桌面应用用于面板观察；不装 DSH 也能用无头纸面 runner |
| 状态目录 | 状态根默认 `~/.dsh/d01-quant`（`D01_STATE_DIR` 可改）；服务 home 在 `<状态根>/state/yuanxi/service`，PID 与日志在 `<状态根>/state/yuanxi/run`，统一模型历史缓存在 `<状态根>/state/yuanxi/cache/bars` |

两点说明：

- **PowerShell 执行策略**：直接运行 `.ps1` 被阻止时，改用
  `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-yuanshi-paper.ps1`（其他脚本同理）。macOS/Linux 用同名 `.sh` 脚本。
- **runtime lock**：纸面 runner 启动时要独占 state 目录的写锁。DSH 里加载着 D-01 量化或桌面应用正在写同一状态根时，它已持锁，runner 会退出并在 `runner.log` 写 `状态目录已被另一个 D-01 实例持有（pid …）；先停止 DSH 面板中的量化实例`。要么先让 DSH 的 D-01 量化实例退出（卸载/停用插件或退出 DSH；只停止一轮会话不释放插件持有的锁）或退出桌面应用再跑 runner，要么不用 runner、直接用面板启动纸面会话（同一套 `engine` / `paper` / `risk` 与同一本纸面账本）。runner 起来后再打开 DSH 面板，D-01 以只读实例加载，可查看状态。

## 第一步：启动模型服务

在 `d01-cockpit-quant` 仓库根目录：

```powershell
.\scripts\start-yuanshi.ps1
```

- 后台启动 `yuanxi_service`，默认 `http://127.0.0.1:8787`；脚本等到 `/health` 通过后返回，并把本地 `baseUrl` 写回 `yuanxi` 配置。首次启动会把仓库 `artifacts/perps/model-{41,42,43}.pt` 导入为 `ys-perps-0.2.0`（legacy `engine=ys` 的 active；不影响统一模型）。
- 服务默认自动训练 **`ys`** 挑战者（`auto_train=true`），默认不自动晋升（`auto_promote=false`）；`-NoAutoTrain` 关闭，`-AutoPromote` 才会开启自动晋升。**统一模型与 MTF 没有自动训练**，训练入口见第二步。
- 设备：默认 `auto`（CUDA 可用则用 CUDA，否则 CPU）。确认 GPU：

```powershell
Invoke-RestMethod http://127.0.0.1:8787/health | Select-Object device, unified_device, legacy_device, cuda_available, gpu_name, torch_version, torch_cuda_version, unified_active
```

  `device` / `unified_device` 是统一模型实际设备；`legacy_device` 为 `cpu`（YS/MTF legacy 仍走 CPU）。要强制 CPU：在当前终端设 `$env:YUANSHI_DEVICE = 'cpu'` 后重启服务/脚本（脚本会把环境变量传给服务），或直接 `python -m yuanxi_service serve --device cpu`。
- 调试时用 `.\scripts\start-yuanshi.ps1 -Foreground`，日志直接输出到终端。`-Port 8788` 改端口（默认 8787；`YUANXI_PORT` 同效）。

```powershell
.\scripts\status-yuanshi.ps1          # 服务/runner/配置/会话/纸面/日志路径；-Port 8788 查其他端口
# 需要 JSON 时走 Node 入口（PS 包装脚本不透传 --json；node 需在 PATH 上）
node scripts\yuanshi-control.mjs status --json
```

脚本会自行查找 Python 与仓库；需要指定时用 `-Python`、`-Repo`、`-ServiceHome`（或环境变量 `YUANSHI_PYTHON`、`YUANSHI_REPO`、`YUANSHI_SERVICE_HOME`）。PowerShell 包装脚本会自动查找 Node（含 DSH 自带运行时和 `Program Files\nodejs`）；直连 `node scripts\...` 时需 `node` 在 PATH，或把 `YUANSHI_NODE` 指向的 node 完整路径用于调用。

## 第二步：训练统一模型

`engine=ys` 的 8 小时模型在服务首次启动时已就绪，不需要训练；`engine=mtf` 是逐周期 legacy。**默认使用统一模型**：一次训练覆盖全部 8 个 profile（3m/5m/15m/1h/4h/8h/12h/24h，默认 `H=1`）：

```powershell
# 默认：8 个 profile、4 品种 × 默认根数、GPU 优先、缓存复用
.\scripts\yuanshi-unified-train.ps1
# 只训练部分周期 / 指定品种与基础历史（-NoConfigure 只训练不切换配置）
.\scripts\yuanshi-unified-train.ps1 -Timeframes 3m,15m,1h,12h -HorizonBars 1 -Symbols BTC,ETH -HistoryBars 2000
# 跨平台等价入口
node scripts\yuanshi-control.mjs train-unified --timeframes 3m,15m,1h,12h --horizon 1 --bars 2000
```

- 训练是同步的，一次只跑一个；服务端请求体上限 64MB（其它 `/v1/*` 为 8MB）。脚本最后打印 JSON 摘要：`version`、`status`、`device`、`architecture`、`input_dim`、`passed_profiles`、`rejected_profiles`、`profiles[]`（每行 `direction_accuracy`、`val_net_mean`、`val_loss`、`val_samples`、`trades`、`reasons`）、`cache`（hits/partial/misses/fetchedPages/saved）、`uniqueCounts`、`dataErrors`、`selected_profile`。
- 退出码 `0`：至少一个 profile 通过验证门；通过 gate 的 profile 全部 active，脚本把 D-01 配置切到 `engine=yuanshi`，`timeframe` 取**最快通过**的 profile（3m→24h 顺序；171257 演示快照为 **4h**，17:26Z 复跑为 12h），`horizonBars` 取该 profile 的 H。`-Timeframes 8h` 只训练 8h，通过后配置即 8h。退出码 `3`：全部 profile 未过门，版本 `rejected`，旧 active 与配置不变。
- 训练前逐 profile 检查样本数（≥240/160/48）；任一 profile 不足返回 400 `insufficient_data`，不会只训练够数的子集。全部不过或失败时，旧 active 继续有效。
- 首次训练要抓 8 周期 × 4 品种 = 32 条序列（约 30–40 秒，176 页），加训练约 30 秒，总 wall 约 60 秒；之后命中缓存（32 hit、0 页），总 wall 约 29 秒（训练约 28 秒）。缓存位于 `<状态根>/state/yuanxi/cache/bars`，本次约 12.2MB。连续重训多个周期可能触发 Binance 418 限流，等几分钟再试；`dataErrors` 会记录失败项。
- 真实结果（2026-12-17 17:13Z 演示快照、默认上下文、单次留出）：**`4h`、`8h`、`12h` 通过验证门并 active**（`12h` `direction_accuracy≈0.5350`、`val_net_mean≈+2.85e-4`；`4h≈0.5174/+4.86e-5`；`8h≈0.5342/+8.14e-5`），版本 `ys-unified-20261217-171257`；`3m/5m/15m/1h/24h` 为 `rejected`，不是可交易周期（`24h` 的 `val_net_mean` 为正但 `direction_accuracy≈0.4932 < 0.50`）。与逐周期上下文版 MTF（仅 `12h` 过门）相比，过门 profile 从 1 个增至 3 个，12h 两项指标更高，4h/8h 由未过门转为通过；`15m`/`5m` 仍需改进。**过门集合不是固定的**：17:26Z 在无 active 干净状态 + 过期缓存复跑得到 `ys-unified-20261217-172623`，仅 `12h`、`24h` 过门（4h/8h 本次未过；4h/8h 的 net 转负、24h 方向升到 0.5045），默认 `auto` 选 `12h`；数据窗口/缓存增量会改变 gate 边缘结果。详情、对比与复跑见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 第 6 节。

查看已有统一模型与各周期效果：

```powershell
# 统一版本、active map、每 profile 的 gate/metrics/val_curve/val_buckets
Invoke-RestMethod http://127.0.0.1:8787/v1/unified/models | ConvertTo-Json -Depth 8
```

也可以看 DSH 驾驶舱（或 Windows 应用）顶部「元始」页：有统一模型时显示「统一模型效果」卡片（GPU/CPU、版本、架构、输入维度、8 周期表；点击周期行看验证累计收益曲线、训练损失与低/高波动分桶）。旧 `ys`/`mtf` 状态不显示该卡片。页面的「启动训练」按当前 `config.engine` 触发：`yuanshi` 时训练全部 8 个 profile；`ys` 时训练 YS 挑战者；`mtf` 时训练当前周期。**面板没有直接选择 `engine/timeframe` 的控件**；改引擎/周期用上面的训练脚本，或 `POST /d01/api/yuanxi/config` 传 `engine`、`timeframe`、`horizonBars`。

legacy 入口（可选，用于对比/回退）：逐周期 MTF 用 `.\scripts\yuanshi-mtf-train.ps1`（或 `node scripts\yuanshi-control.mjs train-mtf --timeframe 12h --horizon 1`；2026-12-17 上下文版仅 `12h|1` 过门）；`ys` 模型首次启动即就绪。

## 第三步：启动纸面 runner 或面板观察

```powershell
# 默认：Engine=yuanshi、Timeframe=auto（演示快照 171257 选 4h；17:26Z 复跑 172623 选 12h）；无 active 时先训练 8 个 profile；目标 +2% / -1% / 24h / 最多 40 笔
.\scripts\start-yuanshi-paper.ps1
# 只使用/训练 8h；指定目标；-ForceTrain 强制重训（会先训练所选 profile）；-Symbols 同时限制训练与交易
.\scripts\start-yuanshi-paper.ps1 -Timeframe 8h -HorizonBars 1 -ProfitPct 2 -LossPct 1 -Hours 24 -MaxTrades 40 -Symbols BTC,ETH -ForceTrain
# legacy：逐周期 MTF / YS
.\scripts\start-yuanshi-paper.ps1 -Engine mtf -Timeframe 12h
.\scripts\start-yuanshi-paper.ps1 -Engine ys
```

脚本按顺序做四件事：启动服务 → 若所选 profile 没有 active（或带 `-ForceTrain`）先训练 → 把 `universe` 设为所选加密永续 → 启动无头纸面 runner。其他参数：`-Timeframe`、`-HorizonBars`、`-HistoryBars`、`-TickSeconds`、`-Port`、`-Python`、`-Repo`、`-ServiceHome`。

- `Timeframe=auto`：从 active map 里按 `3m→5m→15m→1h→4h→8h→12h→24h` 取第一个有 active 的 profile（演示快照 171257 为 `4h`；17:26Z 复跑 172623 为 `12h`；`auto` 只表示取最快通过项，不保证固定 4h）；无 active 或带 `-ForceTrain` 时先训练全部 8 个 profile，再取最快通过项。`-Timeframe 4h|8h|12h` 只使用/训练该 profile（已有 active 直接复用；需要训练时只训练它）。
- 不传 `-Symbols`：训练与交易都用四个品种 `BTCUSDT/ETHUSDT/SOLUSDT/BNBUSDT`（默认根数），`universe` 被设为这四个。`-Symbols BTC,ETH`：训练与 `universe` 都只用这两个品种。`-Symbols`、`-HistoryBars`、`-ForceTrain` 对 `Engine=yuanshi` 与 `Engine=mtf` 生效；`-TickSeconds` 对所有引擎生效。
- 脚本会重写 `config.universe` 为所选加密永续；之后在面板跑普通会话前若需要原来的股票等标的，要在配置里改回。
- `-TickSeconds`（可选，>0 时生效，runner 侧限制 5–300）：覆盖 runner 的默认 tick。默认按周期：`3m`/`5m` 15 秒、`15m` 20 秒、`1h` 45 秒、其余 60 秒（4h 为 60 秒）。
- `trading.mode=live` 时脚本直接拒绝，不会启动 runner，也不会把模式改成 live。
- runner 使用 D-01 同一套 `engine` / `paper` / `risk` 和同一本纸面账本；不是独立的 YUANSHI 账本。目标只是本轮停止条件：任意一条触发即停会话并写复盘；不保证盈利。
- 日志在 `<状态根>/state/yuanxi/run/runner.log`，每行一条 JSON（`session-started`、`tick`、`session-ended` 等）；`runner.json` 记录引擎、周期与目标。
- 2026-12-17 的统一 4h 纸面记录（171257 演示快照）：4 条有效预测、开 2 笔（`SOLUSDT` long、`BNBUSDT` short，`strategyIds=["yuanshi"]`），权益 100,000 → 99,983.62（含开仓成本）；只说明链路可运行，不是收益证明。
- 观察方式：
  - 元始页：服务健康、GPU/CPU、active 版本、当前预测（方向、size、有效期）、统一模型效果（8 周期表、曲线、分桶）；「量化」页：本轮权益、持仓、流水。runner 已持锁时 DSH 是只读实例，可查看状态，不能写配置或启动第二个会话。
  - 命令行：`.\scripts\status-yuanshi.ps1` 查看服务/runner/配置/会话/权益/持仓/日志路径。
  - 接口：`GET /d01/api/yuanxi/status`、`GET /v1/unified/models`（legacy：`GET /v1/mtf/models`）。

## 运行回退、无 GPU 与规则引擎（1.0.54）

- 出厂默认：`yuanxi.enabled=false`（启用后才生效），启用后 `engine=yuanshi`、`autoFallback=true`、`fallbackEngine=rules`。设备默认 `YUANSHI_DEVICE=auto`：有 CUDA 用 GPU，没有就用 CPU；CPU 上仍跑统一模型（较慢），**不是**切到规则引擎的条件。
- 模型引擎（`yuanshi`/`mtf`/`ys`）没有有效模型信号（服务未启动、无 active、无有效预测等）时：`autoFallback=true` → 新开仓回退经典 D-01 规则（`fallbackEngine=rules`）或不开新仓（`flat`）；模型恢复后自动切回。`autoFallback=false` 时不回退、保持空仓等待。
- 完全不用模型：`engine=rules`（经典规则，不调用模型；服务/GPU 仅参考）。没有 torch 或只想用原策略时选它。
- 配置：元始页「运行与回退」控件/提示条；`POST /d01/api/yuanxi/config` 传 `{engine, autoFallback, fallbackEngine}`；`config.json` 的 `yuanxi` 字段。脚本：`.\scripts\start-yuanshi-paper.ps1 -Engine yuanshi|mtf|ys|rules`（默认 `yuanshi`；`unified` 别名仍接受；`-Engine rules` 走经典规则）；`node scripts\yuanshi-control.mjs start-paper --engine ...`。脚本没有单独的 fallback 参数。
- 设备与回退是两层：`YUANSHI_DEVICE=auto|cuda|cpu` 只选 GPU/CPU；`autoFallback`/`fallbackEngine` 只在没有模型信号时决定用规则还是空仓。旧 `ys`/`mtf` 仍走 CPU。
- macOS 没有 1.0.53/1.0.54 Windows 安装版；用 DSH 插件或仓库 `.sh` 脚本 + CPU 版 torch，`auto` 会选 CPU。Windows 上没装 Python/torch 时应用仍能打开：`engine=rules` 或默认回退 `rules` 仍可用；要跑模型需另装 Python + torch（`YUANSHI_PYTHON` 可指定）。
- 元始页提示：无 CUDA 已用 CPU、强制 CPU、当前规则引擎、已回退 rules/flat、自动回退已关闭。确认设备看 `/health` 的 `device`、`cuda_available`、`gpu_name`。完整矩阵、`/health` 字段、常见问题与实测记录见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)；1.0.54 改动见 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)。

## 元始训练室（1.0.55，研究预览）

元始页新增「元始训练室 · 宏观增强模型」：K 线技术 + 跨资产宏观 + 加密/链上代理 + 政策文档计数 + 时间/事件日历（116 维、seq 32、1D CNN + MLP、137,122 参数）的研究模型；可开始 4 小时长训、快速验证、停止，实时看 epoch/loss/val acc/高置信度 acc+覆盖/逐 profile/online 回放。控制面：`GET /d01/api/yuanxi/macro/status`、`POST /d01/api/yuanxi/macro/start|stop`、`node scripts/yuanshi-macro-train.mjs start|status|stop`。训练器在 `Project-YUANSHI/tools/yuanshi_macro/`。

**它只写 `<状态根>/state/yuanxi/macro/`，不改变线上 171257、不参与 paper；65% 是目标，未达到**：真实 test overall 0.492–0.524、20% 高置信档 0.485–0.571、10% 档最高 0.586、netMean 全负；`--online` 是历史 walk-forward 回放，不是实盘反馈。`model.pt` 未接 forecast/paper。完整数据源、因果、结果、限制见 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)；1.0.55 改动见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)。

## 1.0.58：全量模型 v2、手动部署/回退、设置入口与版本清理

- **全量模型 v2（full）**：341 维 / 440,354 参数；在 base 116 维上加多周期上下文 45、衍生品 17、额外宏观 30、中国术数/历法 133；`--feature-set full`、`--model-size full`。真实对照（同数据、4h/8h/12h/24h、3 seeds）：base test 0.51155 / hc20 0.5446；no-cn 0.50875 / 0.5258；full **0.51931 / 0.5410@28.80%**、hc10 **0.5649@15.63%**、netMean −0.001864。**65% 未达；full 不是全面优（hc20/hc30 base 略高、24h 更弱、train .881 过拟合更重）；术数无科学证据、六壬/梅花/紫微/奇门为简化算法，不能证明玄学有效。** 详见 [YUANSHI-ALL.md](YUANSHI-ALL.md)。
- **手动部署/回退**：模型版本区宏观组 4 个（full `ys-macro-20261218-081830` active；`191405`、`ft-064452`、`ft-191516` archived）；archived 行有「部署 / 回退到此版本」→ `POST /d01/api/yuanxi/macro/deploy`（无单独 rollback 路由，回退=deploy 旧版本）；阈值按版本 sidecar 自动切（full `.20618413`；base/ft `.1928419`）；主引擎下一 tick、loop 下一 live 边界生效；运行中 loop 不因 deploy 重启；旧 slot 旧版本行被忽略（`version_mismatch`，灰显/flatten）。full 需新 `live.py`：旧 loop（base 代码）08:25:37Z 停，新 run 08:25:39Z 起（pid 42032，ends 2026-12-25T08:25:39Z，nextTick 12:03:00Z）。
- **当前**：deploy full active、阈值 .20618413；新 run warmup（历史回放、full 训练见过部分段）656/656、176 trades、eq 100,000→100,886.86（+0.89%）、acc 59.15%、hc 66.39%@36.74%（241）；**不能当 65% 达标/未来成绩**；evolution accepted 2/rejected 1。主纸面仍 100,000 / 0 仓 / 0 trades；08:00Z 首 8 条 live（base ft）全低于阈值 → highConf 0/traded 0、未开仓（不是故障）；当前 `no_forecast`（灰）；下一 12:00Z（本地 20:00，grace→约 12:03Z）起 full 用 .20618413 生成 live，是否高置信/开仓未知，以 state 为准。**实盘仍未启用**（无密钥、paper、无真实下单）。
- 界面：设置页新增「元始模型 / 元始训练室」+「打开元始」；行情/驾驶舱不再显示 `v3.8.4`（顶栏应用版本 pill 保留；root bundle 版本仍 3.8.4 但不显示）；无 live/低置信/版本切换改灰显（`等待 live 预测`、`低置信 · 不交易`、`等待 live`、`版本切换中 · 等待下一边界`、`未上线`），真实 error 才红。截图 `docs/demo/23-macro-full-rollback.png`、`24-market-no-v384.png`、`25-cockpit-no-v384.png`（lead 随后落盘）。详见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)。
## 主引擎 `engine=macro`、模型版本与 7 天模拟盘（1.0.57 记录）

**1.0.57 起宏观模型接成 D-01 主引擎 `engine=macro`**：`engine=macro` 时主 D-01 纸面/实盘路径使用 `state/yuanxi/macro/deploy.json` 指向的宏观模型（当前 `ys-macro-ft-20261218-064452`）。当前主 config：`enabled=true, engine=macro, timeframe=4h, horizonBars=1, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten`；`universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]`；`trading.mode=paper`；paper 已 reset 为 100,000、无仓无交易，session running（约 07:06Z→12-25 07:06Z，goals 999/999/168h/99999）。主引擎只吃 `source='live'` 的宏观 live 预测（warmup 不进主交易信号），仅高置信（`highConf && confidence>=0.1928419`）且 `deploy.active` 才生成信号；下一 4h/8h 边界 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z），主纸面下一 tick 起使用，实际以 state 为准。**这是纸面，不是实盘；实盘尚未启用**：无交易所密钥、`trading.mode=paper`，没有真实下单（同一 `engine=macro` 已接实盘路径，但不能写成“已实盘/已赚钱”）。
**模型版本区**现在显示两组：统一模型 3 个（`ys-unified-*`；171257 仍是 unified active，但主 config 已是 `macro`，切回 `engine=yuanshi` 才用 171257）与宏观组（当前部署 `ft-20261218-064452` active；baseline `191405`、历史 `ft-191516` archived）；`engine=macro` 时统一效果卡隐藏；宏观版本没有统一 promote，由部署/微调门控管理。截图 `docs/demo/21-macro-main-engine-models.png`、`22-macro-main-paper-running.png`（随后补）。
**独立元始宏观模拟盘**仍跑（pid 12580、running、ticks 48+、deploy `ft-20261218-064452`）：当前快照 warmup 656/656/96 trades、eq 99,691.57（−0.31%）、acc 56.10%、hc 57.76%@17.68%（116）、经验 656；下一 live 边界 08:00Z。它是独立的 experiment/experience 账户（`live/ledger.json`），与主 `state/paper.json` 两本账；warmup 为历史回放，当前为负收益，65% 未达，7 天最终未知。微调晋升→deploy 更新→主引擎下一 tick 用新版本；**主纸面/实盘真实成交、滑点、手续费未回灌 experience**（当前经验为独立 loop 同信号 1-bar 结果），真实反馈闭环未完成。进程不保活；7 天后需重新上线/启动；新 run 重置 live 账本并重新 warmup（evolution 保留）；`deploy.active=false` 暂停（不新开仓、pending 仍结算）；`live/stop.flag` 优雅停止。详见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)、[RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)；1.0.56 的独立模拟盘历史与事故见 [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md) 与 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)。
## Windows 桌面应用（可选）

**安装版（推荐）**：`D-01-Cockpit-Setup-1.0.58.exe`（当前版本；115,531,955 字节，SHA-256 `7F7289A0FF1BCF2F1A39F403A47AC75A3FA43C3FB14EC8320F038DF939B2DDC4`；见 [v1.0.58 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.58) 与 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.57.md)）。已装 1.0.57 可在标题栏更新（已实测）；新装用 Setup。按用户安装到 `%LOCALAPPDATA%\Programs\`，无需管理员，创建桌面/开始菜单快捷方式。上一版 [v1.0.57 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.57)（以及 v1.0.56、v1.0.55、v1.0.54）保留供手动重装。完整说明见 [WINDOWS-APP.md](WINDOWS-APP.md) 第 11–14 节与 [RELEASING.md](RELEASING.md)。

1. 运行 `D-01-Cockpit-Setup-1.0.58.exe`（静默安装可加 `/S`）；安装完成后双击桌面「D-01 Cockpit」或应用内自动启动。已装 1.0.57 则等标题栏更新 pill，点更新后自动下载并重启安装（1.0.57 → 1.0.58 已实测：08:24:51 executing → 08:25:01 `updater ready: current=1.0.58`；CDP 重启 PID 26588；`/health` cuda；7 天 loop/主纸面继续；见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)）。
2. 应用会自动探测/复用 `http://127.0.0.1:8787` 的 YUANSHI 服务；没有则用本机带 `torch`/`numpy` 的 Python 在后台启动（`--no-auto-train --no-auto-promote`，只启动服务，不改 D-01 配置）。找不到 Python 时窗口仍可打开，「元始」显示服务未连接。
3. 顶部「元始」页查看服务健康、GPU/设备、预测、统一模型效果与训练入口；「量化」页看纸面会话。演示状态根已预置统一模型（171257：`4h/8h/12h` active、缓存、2 笔纸面持仓、4 条预测）；1.0.54 起元始页另有「运行与回退」控件与提示条。1.0.53 的演示截图可能仍显示旧的 `unified` 引擎标签，以 1.0.54 实机为准。
4. **应用内更新**：标题栏右上角的更新按钮自动检查 GitHub Release。显示 `发现新版本 vX · 点击更新` 时点一下 → 下载（显示百分比）→ 自动重启安装；完成后按钮显示 `vX · 已是最新`。升级保留 `D01_STATE_DIR`/默认状态根里的模型、缓存、纸面账本与配置；不需要重新下载 zip/解压。更新失败会保留旧版本，按钮显示 `更新检查失败 · 重试`（刚发布时可重试或重启应用）。
5. 使用统一模型：桌面应用不会自动把 `engine` 改成 `yuanshi`（1.0.54 出厂默认 `engine=yuanshi`、`enabled=false`；旧状态仍可能是 `engine=ys`）。可在仓库侧用同一 `D01_STATE_DIR` 运行 `yuanshi-unified-train.ps1`（会写入 `engine=yuanshi`、`timeframe` 为最快通过项），或使用预置的演示状态；演示步骤见 [YUANSHI-DEMO.md](YUANSHI-DEMO.md)。**注意桌面应用运行时持有状态目录写锁**，headless runner 不要与它同时作为写实例；先跑完纸面或只用应用观察。
6. 常用环境变量：`D01_STATE_DIR`（状态根，应用与服务共用）、`YUANSHI_PYTHON`（指定 Python；本机用户级已设置，应用也会自动查找常见 venv）、`YUANSHI_DEVICE=cpu`（强制 CPU；不设时服务自动选 CUDA/CPU）、`D01_UPDATE_PROXY`（更新代理；本机自动探测 7890）、`YUANSHI_AUTOSTART=0`（关闭自动启动）、`YUANXI_PORT`（默认 8787）。日志：`<状态根>/state/yuanxi/run/app-service.log`、`app-update.log`。
7. 旧版便携包仍在 `apps/desktop/dist/`（`D-01 Cockpit-1.0.51-win32-x64.zip`；不参与应用内更新）。从 DSH 终端启动便携 exe 时需先清 `ELECTRON_RUN_AS_NODE`（`Remove-Item Env:ELECTRON_RUN_AS_NODE`），或用 `D-01 Cockpit.cmd`。包未做代码签名，SmartScreen 可能提示；不内嵌 Python/torch，换机需自备 Python 环境。详见 [WINDOWS-APP.md](WINDOWS-APP.md)。

## 停止

```powershell
.\scripts\stop-yuanshi-paper.ps1              # 停 runner 与会话，并停托管服务
.\scripts\stop-yuanshi-paper.ps1 -KeepService # 只停 runner 与会话，保留服务
.\scripts\stop-yuanshi.ps1                    # 同上（停 runner 与服务）
.\scripts\stop-yuanshi.ps1 -KeepService       # 只停 runner
```

- `stop-yuanshi.ps1` 与 `stop-yuanshi-paper.ps1` 默认都会同时停 runner、纸面会话和脚本托管（有 PID 文件）的服务；`-KeepService` 只停 runner。
- 服务不是脚本启动（没有 `service.pid`）时，stop 不会结束它；按提示手动结束进程（Windows 应用会自动管理/复用服务，见 [WINDOWS-APP.md](WINDOWS-APP.md) 4.2）。
- 会话停止后写复盘；已产生的成交与权益保留在纸面账本和归档里。

## 状态、日志与 PID

默认状态根 `~/.dsh/d01-quant`（`D01_STATE_DIR` 可改）：

| 路径 | 内容 |
| --- | --- |
| `<状态根>/state/yuanxi/run/service.pid`、`service.log` | 脚本托管的模型服务 PID 与日志；桌面应用的自动服务日志是 `app-service.log` |
| `<状态根>/state/yuanxi/run/runner.pid`、`runner.log`、`runner.json` | 纸面 runner 的 PID、JSON 行日志、引擎/周期/目标 |
| `<状态根>/state/yuanxi/service/unified/` | 统一模型：`registry.json`（版本、active map、每 profile 指标/曲线/分桶）与 `models/<version>/model-<seed>.pt` |
| `<状态根>/state/yuanxi/service/mtf/`、`registry.json`、`models/` 等 | legacy MTF 注册表；YS 的 `registry.json`、`models/`、`predictions.jsonl`、`samples.jsonl`、`jobs/` |
| `<状态根>/state/yuanxi/cache/bars/` | 统一训练历史缓存：32 个 `<SYMBOL>-<tf>.json`，本次约 12.2MB；可整体移走重建 |
| `<状态根>/state/yuanxi/mtf-state.json` | D-01 侧 MTF/统一模型本地预测缓存与最近刷新/训练（`lastRefresh`、`lastTrain`） |
| `<状态根>/state/paper.json`、`archive/` | D-01 纸面账本与本轮归档；runner 与面板共用 |

`status-yuanshi.ps1` 会打印当前实际日志路径；状态根等完整路径见 `node scripts/yuanshi-control.mjs status --json` 的 `paths`。换状态目录时，启动脚本、桌面应用与 DSH 进程要使用同一个 `D01_STATE_DIR`；只在终端里改，DSH 仍会读默认目录。

## 常见问题

**GPU / CUDA / CPU 回退**

- 先确认当前 Python 的 torch：`python -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.version.cuda)"`。GPU 训练需要 CUDA 版 torch（本机 `torch 2.6.0+cu124`）。
- `/health`：`device` / `unified_device` 为统一模型设备；`cuda_available`、`gpu_name`、`torch_version`、`torch_cuda_version`、`legacy_device` 可用于排查。`device=cpu` 说明当前 Python 是 CPU 版 torch、CUDA 不可用，或设了 `YUANSHI_DEVICE=cpu`。
- 回退 CPU 仍可运行（较慢）；本机验证只覆盖 RTX 4060 Ti + `torch 2.6.0+cu124`。其它显卡/驱动未验证；不要把 GPU 时长当成通用基准。
- 要强制 CPU：`$env:YUANSHI_DEVICE='cpu'` 后重启服务/脚本（或 `python -m yuanxi_service serve --device cpu`）；YS/MTF legacy 始终 CPU。

**找不到 Python、torch 或 numpy**

- 先安装：在 `Project-YUANSHI` 根目录 `python -m pip install -r requirements-gpu.txt`（CUDA 研究环境；本机 `torch 2.6.0+cu124`）或 `requirements-service.txt`（CPU 版）；没有 GPU 时服务会回退 CPU。
- 用 `-Python C:\path\to\python.exe` 或 `YUANSHI_PYTHON` 指定解释器；脚本先找 `YUANSHI_PYTHON`，再找 harness / 工作区 / 仓库的 `.venv`，最后用 PATH 上的 `python3` / `python` 做 `import torch, numpy` 探测。Windows 应用也按类似顺序查找（见 [WINDOWS-APP.md](WINDOWS-APP.md) 4.3）。
- 找不到 Node 时设置 `YUANSHI_NODE`；PowerShell 包装脚本会自动查找 DSH 自带运行时和 `Program Files\nodejs\node.exe`。`node scripts\...` 直接调用时要求 `node` 在 PATH 上。

**提示找不到 Project-YUANSHI**

两个仓库放在同一父目录（`<父目录>/d01-cockpit-quant`、`<父目录>/Project-YUANSHI`），或设置 `-Repo` / `YUANSHI_REPO` 指向 Project-YUANSHI 根目录（需含 `yuanxi_service/__main__.py`）。

**统一模型没有 profile 通过（退出码 3）**

- 看 `passed_profiles`、`rejected_profiles` 与 `profiles[]` 里的 `reasons`；例如 24h 是 `direction_accuracy` 0.4932 < 0.50，尽管 `val_net_mean` 为正。全部不过时版本为 `rejected`，旧 active 与配置不变。
- 2026-12-17 默认上下文数据下，统一模型仅 `4h/8h/12h` 过门，`3m/5m/15m/1h/24h` 未过；`15m/5m` 仍需改进。加大 `-HistoryBars` 或换 profile 不保证能过。
- 训练接口的 `options` 可改门槛与训练参数，属研究用途；正式比较仍以默认门槛为准。
- 已有 active 时重训失败不会替换它；`start-yuanshi-paper.ps1 -ForceTrain` 在重训失败但有旧 active 时会继续用旧 active。

**缓存与限流**

- 缓存目录：`<状态根>/state/yuanxi/cache/bars/`；命中条件为缓存行数 ≥ 需求且最后已收盘 bar 距今不超过 2 个周期；过期只补尾部，缓存新鲜但不足则向前补旧；合并按 ts 去重、保留缺口。
- 首次抓取约 30–40 秒（176 页）；缓存命中后第二次训练 0 页面请求、wall 约 29 秒。连续重训多个周期可能触发 Binance 418 限流，等几分钟再试；失败进 `dataErrors`，缺 base 的 profile 被跳过。
- 当前 CLI/面板没有 `--no-cache` 开关；要强制重抓，训练结束后移走或清空缓存目录（或换 `D01_STATE_DIR`），下次训练会重新翻页。`noCache:true` 仅作为 `collectUnifiedHistory` 的库级选项存在。缓存只影响取数，不改变模型或 gate。

**端口被占用**

用 `-Port 8788`（或 `YUANXI_PORT=8788`）重启服务与 runner 脚本；启动脚本会把新端口写回 `yuanxi.baseUrl`。默认端口上已有健康的本服务时，`start-yuanshi.ps1` 会直接复用并提示。若被其他程序占用，启动会在健康检查超时后失败，先看 `service.log`。Windows 应用固定探测 8787；改端口时需在元始页把 `baseUrl` 改成同一地址（自动启动不会改配置）。

**runner 起不来或没有信号**

- 看 `runner.log` 的首条 `fatal`：`trading.mode=live`、`yuanxi.enabled=false` 或 `状态目录已被另一个 D-01 实例持有`。
- 锁冲突：先退出桌面应用或 DSH 的 D-01 量化实例，或不用 runner 改走面板；不要在同一状态根上同时写。
- 没有信号：确认 active map 里有当前 profile（统一模型默认 `auto` 会取最快 active，当前 4h；`-Timeframe 12h` 需要 `12h|1` 已有 active），且 `universe` 含被模型训练过的品种。`engine=ys` 只在 UTC 00/08/16 的预窗口刷新。
- 上下文缺失：统一模型缺上下文不跳过品种，而是把对应槽置 0 + mask 0；只有基础 bars 问题（`missing_bars`、`insufficient_bars`、`gap_in_window`、`symbol_not_trained` 等）才 skipped。legacy MTF 缺上下文会 400 `missing_context_bars` 或 skipped `missing_context`/`insufficient_context`。
- 训练/刷新失败会写 `service.log` 与 `runner.log`，服务端错误也可从「元始」页的最近错误看到。

**切换引擎、周期或回退**

- 统一模型：`.\scripts\yuanshi-unified-train.ps1 -Timeframes <tf> -HorizonBars <H>` 训练并切换；`-NoConfigure` 只训练。`-Timeframes` 是子集；`start-yuanshi-paper.ps1 -Timeframe 4h|8h|12h` 只使用/训练该 profile；`-ForceTrain` 强制重训。
- 模型版本回退：已归档且通过 gate 的统一版本可在「元始」页模型列表点「回退」（`promote` 传入 `ys-unified-*` → activate，会恢复该版本所有通过 profile），或 `POST /v1/unified/models/{version}/activate`。MTF 对应 `ys-mtf-*`；YS 对应 `POST /v1/models/{version}/promote`。这里的“回退”是换回旧模型版本；**运行回退**（模型无信号时用 `rules`/`flat`）是另一项配置，见上文「运行回退、无 GPU 与规则引擎」与 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。
- 统一模型不支持 `reject`；MTF 不支持 `reject`；YS shadow 仍可拒绝。统一模型/MTF 不自动训练、不写预测台账、不回流训练；`ys` 的自动训练与样本回流不受影响。
- 旧 `engine=mtf`（逐周期）与 `engine=ys` 仍可显式使用：`-Engine mtf` / `-Engine ys`、`yuanshi-mtf-train.ps1`；结果与限制分别见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)、[YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md)。

**状态目录、纸面账本与重置**

- runner 与面板共用 D-01 纸面账本 `<状态根>/state/paper.json`，权益、持仓、成交与普通纸面会话一致；纸面权益约 10 万 U 起（D-01 默认本金），盈亏按 D-01 的费率/滑点/资金费口径记账，不是模型验证段的 `val_net_mean`。
- 重置纸面：先 `stop-yuanshi-paper.ps1` 停掉 runner、会话与托管服务；纸面账本走 D-01 现有接口 `POST /d01/api/reset`（会话运行、实盘或存在待处理订单时拒绝）。它重置纸面账本，不清 `archive/`，也不清 `state/yuanxi/` 下的服务目录与缓存。不要手改或手删 `paper.json`。
- 清模型或服务状态：先停止服务并备份 `<状态根>/state/yuanxi/service`。删除其中 `unified/` 只影响统一模型与注册表；`mtf/` 只影响 legacy MTF；删除整个 service home 会同时丢掉 YS 的 active、预测/样本/训练记录、MTF 与统一模型。重启后 YS 会从仓库 `artifacts/perps` 重新导入 `ys-perps-0.2.0`，统一模型与 MTF 需重新训练。`<状态根>/state/yuanxi/cache/bars` 只是历史缓存，可单独移走重建；`mtf-state.json` 只是本地预测/刷新缓存。
- 换一个干净的状态根可同时隔离纸面账本、服务、锁与缓存：新开终端与桌面应用设置同一个 `D01_STATE_DIR=<新目录>`；不要在旧 runner 仍在运行时切换。
