# YUANSHI 统一模型演示

> 分支：`feat/yuanshi-integration` · 2026-12-18。
> 相关：[统一模型](YUANSHI-UNIFIED.md) · [快速开始](YUANSHI-QUICKSTART.md) · [Windows 桌面应用](WINDOWS-APP.md)。

本文给出统一模型演示的流程、演示状态的内容与讲解口径。全部产物在 `docs/demo/`：4 张截图 + 1 段 62 秒录屏（2560×1440，最大化窗口，ffmpeg gdigrab 录制）。**这些产物录制于桌面 1.0.53 时期**：界面里的引擎标签仍显示 `unified`，也没有 1.0.54 的「运行与回退」控件与提示条，也没有 1.0.55 的「元始训练室 · 宏观增强模型」；1.0.54 起引擎名改为 `yuanshi`（旧 `unified` 仍读入归一化），回退与无 GPU 说明见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)，改动见 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md) 与 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)。截图不重拍也成立，但不要把旧标签当作 1.0.54/1.0.55 的界面。

## 1. 演示产物

| 文件 | 内容 |
| --- | --- |
| [录屏：YUANSHI 统一模型（demo/yuanshi-unified-demo.mp4）](demo/yuanshi-unified-demo.mp4) | **62 秒、2560×1440、H.264、约 1.1MB**（ffmpeg gdigrab 录制）：Windows 应用「元始」总览 → 点 4h/8h/12h 行看曲线/分桶 → 预测与模型版本 → GPU 状态终端（`nvidia-smi`、`/health` device=cuda、unified 171257）→ 回应用。录屏里的 GPU 证据来自状态终端与 `/health`，**不是录屏中的实时训练**；真实训练证据见截图 03、registry 与训练记录 |
| [截图 01：统一模型效果（demo/01-unified-model-effects.png）](demo/01-unified-model-effects.png) | 「元始」页「统一模型效果」卡片：GPU/CPU、版本、架构、输入维度、8 周期表与 gate |
| [截图 02：单周期曲线与分桶（demo/02-unified-profile-curve.png）](demo/02-unified-profile-curve.png) | 选中 12h（或 4h）后的验证累计收益曲线、训练损失、低/高波动分桶 |
| [截图 03：训练、GPU 与缓存（demo/03-training-gpu-cache.png）](demo/03-training-gpu-cache.png) | 真实训练试跑的控制台 + 界面（独立试跑状态 `172219`）：CUDA / RTX 4060 Ti、训练 28.4 秒、峰值约 252MB；训练窗口显示选中 profile 为 12h（H=1）与 4 个版本 |
| [截图 04：预测与模型版本（demo/04-forecasts-and-versions.png）](demo/04-forecasts-and-versions.png) | 12h 选中态、4 条当前预测（BTC/ETH 空仓、SOL long、BNB short）与 3 个统一版本（2 个 archived + 1 个 active） |

截图 01/02/04 与第 2 节的 `demo-state` 一致（3 个版本、active `171257`）；录屏使用同一演示主状态。截图 03 是独立训练试跑后的状态 `ys-unified-20261217-172219`：4 个版本、12h 累计 +1993.2bp、低/高波动 55.7%/+1.8bp 与 48.3%/+4.8bp；它只用于说明真实训练输出、GPU 占用与版本列表，**不要与 `demo-state` 的 171257 数值混用**。

## 2. 演示状态（2026-12-18）

本次录屏使用预置的独立状态根（`D01_STATE_DIR`，约定为 `demo-state`；不写入默认 `~/.dsh/d01-quant`）。状态内容：

| 项 | 值 |
| --- | --- |
| `yuanxi.engine` / `timeframe` / `horizonBars` / `mode` | `yuanshi`（演示状态由旧 `unified` 别名读入/归一化；1.0.53 界面显示旧值）/ `4h` / `1` / `primary`；`enabled=true` |
| `trading.mode` / `universe` | `paper` / `BTCUSDT、ETHUSDT、SOLUSDT、BNBUSDT` |
| 统一模型版本 | registry 保留 `ys-unified-20261217-171127`、`ys-unified-20261217-171221`、`ys-unified-20261217-171257`；三者指标相同；**active 为 `171257`** |
| active map | `4h` / H=1、`8h` / H=1、`12h` / H=1 → `ys-unified-20261217-171257` |
| 通过 / 未过 profile | 通过 `4h`、`8h`、`12h`；未过 `3m`、`5m`、`15m`、`1h`、`24h`（24h 仅方向准确率不足） |
| 17:26Z 复跑（独立状态根 `clean-test`，不是演示主状态） | 无 active + 复制过期演示缓存，默认 `start-paper --engine unified --timeframe auto`：`ys-unified-20261217-172623`，passed 仅 `12h`、`24h`（4h/8h 本次未过；3m/5m/15m/1h 仍不过）；auto 选 `12h|1`，runner 正常启动；train 29.3s、wall 41.4s、`cacheHits=24`、`fetchedPages=8`、device=cuda |
| 历史缓存 | `<状态根>/state/yuanxi/cache/bars/`：32 个文件，共 12,757,761 字节（约 12.2MB） |
| 当前预测 | 4h 最近一次刷新（entry 16:00Z）：`saved=4/expected=4`，`modelVersion=ys-unified-20261217-171257`；BTC/ETH 空仓、SOL long（size +0.0908）、BNB short（size −0.0659），4 条均有效 |
| 纸面账本 | 权益 100,000 → 99,983.62；持仓 `SOLUSDT` long、`BNBUSDT` short（`strategyIds=["yuanshi"]`） |
| 纸面 runner 记录 | `runner.log`：17:13:40Z 启动，tick 2（17:14:12Z）`signals=4`、`openPositions=2`、`equity=99983.62`、`failures=0`；17:14:32Z 手动停止 |
| 服务日志 | `state/yuanxi/run/app-service.log`（桌面应用自动启动/复用服务）；`/health` 返回 `device=cuda`、`gpu_name="NVIDIA GeForce RTX 4060 Ti"`、`torch_version="2.6.0+cu124"`、`legacy_device="cpu"` |

演示状态是 2026-12-17 真实训练/纸面记录的快照，不是收益证明；纸面只开了 2 笔，样本很小。`desktop-demo-state` 是桌面应用启动/截图验证用的另一份状态（见 [WINDOWS-APP.md](WINDOWS-APP.md) 第 7 节），录屏主状态为 `demo-state`。

**数据窗口会变，过门集合不是固定的。** 演示状态 `4h/8h/12h`（171257）是 17:13Z 快照。17:26Z 用“无 active 干净状态 + 复制旧演示缓存”复跑（`clean-test`，同一默认 `start-paper --engine unified --timeframe auto`）：`172623` 的 passed 仅 `12h`、`24h`——4h/8h 的 `val_net_mean` 转负未过，24h 的方向准确率升到 0.5045 转为通过，3m/5m/15m/1h 仍不过；`auto` 因此选 `12h|1`（不是 4h）。门槛、模型与训练参数都没改，差别来自数据窗口与缓存增量。**演示/截图/录屏是 171257 快照；不要把 `4h/8h/12h` 或 `auto=4h` 写成固定事实。** 详细数字见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 6.2。

## 3. 演示流程（建议顺序）

时间约为 3–5 分钟；最终步骤以录屏稿为准。

1. **启动桌面应用**：设置 `D01_STATE_DIR=<演示状态根>`、`YUANSHI_PYTHON=<带 torch/numpy 的 python.exe>`，双击 `D-01 Cockpit.exe`（或 `D-01 Cockpit.cmd`）。应用自动探测/复用 `http://127.0.0.1:8787` 的 YUANSHI 服务；窗口打开后检查 `http://127.0.0.1:8787/health` 的 `device=cuda`、`gpu_name`、`unified_active`。详见 [WINDOWS-APP.md](WINDOWS-APP.md) 6 节。
2. **「元始」总览**：服务健康、GPU · CUDA、active 统一模型 `ys-unified-20261217-171257`（演示状态 `auto` 选 4h；17:26Z 复跑会选 12h）；顶部状态栏显示「纸面：持仓 2」；当前 4 个 4h 预测（BTC/ETH 空仓、SOL long +0.0908、BNB short −0.0659，均有效）。「统一模型效果」卡片显示：GPU · CUDA、架构 `538→384→192→3`、输入维度 538、训练耗时 28.4 秒、峰值显存 252MB、验证样本 9760、验证门「通过 3 / 未过 5」、整体方向准确率 49.4%、整体 `val_net_mean` +0.42bp。
3. **讲统一模型卡片**：一组权重覆盖 8 个 profile；输入 538 = 456 基础 + 64 上下文（8 槽 × 8）+ 8 mask + 10 profile；三 seed；训练耗时 28.4 秒、峰值 GPU 251.66MB（预留 416MB）；整体方向准确率与整体 `val_net_mean` 只是聚合展示，门是逐 profile 的。
4. **按周期表**：`4h`、`8h`、`12h` 通过并 active；`3m/5m/15m/1h/24h` 未过；点 24h 行读出原因（`direction_accuracy` 0.4932 < 0.50，`val_net_mean` 其实为正）；3m/5m/15m/1h 则方向与净收益都不足。
5. **点 4h 行**：验证累计收益曲线末值 +447.3bp（逐样本 `size×net − |size|×0.0016` 累加，末值 +0.04473）、训练损失（30 个 epoch 从约 0.187 降到约 0.022）、低/高波动分桶（低波动 460 样本 48.7% / −3.8bp；高波动 460 样本 54.8% / +4.8bp）。
6. **点 12h 行**（更直观）：累计末值 +1707.1bp（+0.17071）；低波动 300 样本方向准确率 58.3%、`val_net_mean` +0.59bp；高波动 300 样本方向准确率 48.7%、`val_net_mean` +5.1bp（原始值 +5.88e−5 / +5.10e−4）。说明不同波动条件下结果不同，总体均值会掩盖差异；界面标为「波动分桶（CIRL 视角）」，但它只是波动条件报告，不是完整 CIRL 实现。
7. **当前预测与模型版本**：4 条当前预测（BTC/ETH 空仓、SOL long、BNB short）与 3 个统一版本（`171127` archived、`171221` archived、`171257` active；均有 4h/8h/12h 通过）；2 笔纸面持仓（`SOLUSDT` long、`BNBUSDT` short，`strategyIds=["yuanshi"]`）与 `runner.log` 的 4 条信号对应。目标（+1% / −1% / 1 小时 / 最多 4 笔）只是停止条件；2 笔纸面记录只说明链路可运行。
8. **GPU 状态终端**（录屏中的 GPU 证据）：`nvidia-smi` 显示 NVIDIA GeForce RTX 4060 Ti、驱动 560.94；`/health` 显示 `device=cuda`、`gpu_name="NVIDIA GeForce RTX 4060 Ti"`、`torch_version="2.6.0+cu124"`、`torch_cuda_version="12.4"`、`unified_device=cuda`、`legacy_device=cpu`、`unified_active=3`。录屏展示的是**状态**，不是实时训练；真实训练证据是截图 03（训练窗口 28.4 秒、约 252MB、状态 `172219`）与 registry/训练记录：首次全量 wall 60.28 秒（训练 29.65 秒、缓存 miss 32/176 页）、缓存命中 wall 29.19 秒（训练 28.40 秒、cache hit 32/0 页）、缓存 12.2MB。
9. **收束**：统一模型一次训练、一个版本覆盖多个 profile；在 171257 演示快照下，过门 profile 为 3 个（4h/8h/12h），逐周期版为 1 个（12h）；但 17:26Z 复跑为 2 个（12h/24h，4h/8h 未过），过门集合会随数据窗口/缓存增量变化；15m/5m 两次都未过。单次留出、不是收益保证，也不是完整 CIRL；下一步要解决短周期的方向与扣费后收益。

## 4. 讲解口径

可以说：

- 统一参数化模型：一套权重（三 seed 集成）、8 个上下文槽 + mask + profile 参数，训练样本是 8 个 profile 训练切分的并集。
- 每个 profile 独立留出（最后 20% entry slots）、独立验证门；通过 gate 的 profile active，其余保持原 active 或 rejected；版本可整体回退。
- 2026-12-17 17:13Z 演示快照：4h/8h/12h 过门并 active；12h 的 `direction_accuracy` 0.5350、`val_net_mean` +2.85e−4；4h 0.5174/+4.86e−5；8h 0.5342/+8.14e−5；这些是单次留出的逐样本研究指标，不是组合净值。
- 数据窗口/缓存增量会改变过门集合：17:26Z 复跑（`clean-test`，无 active + 旧缓存）只通过 `12h`、`24h`（12h 0.5200/+3.83e−4；24h 0.5045/+1.51e−4），4h/8h 的 net 转负未过，auto 选 12h；两次都没有改门槛/模型/参数。不能把一次快照的 active 集合当成稳定结论。
- 默认 GPU（CUDA，可用时），CPU 可回退；缓存命中后二次训练 0 页面请求；GPU 只在本次 RTX 4060 Ti + torch 2.6.0+cu124 上验证。
- 桌面应用自动启动/复用本机服务；应用与服务共用状态根与账本；不内嵌 Python/torch，需要本机 Python 环境。
- 设计依据来自把学习过程纳入评测的思路（时间顺序、独立验收、可回滚、波动分桶、三 seed）；统一模型只实现了其中一部分。

不要说：

- “保证盈利”“稳定达到收益目标”“可以实盘”“所有周期都可以交易”“15m/5m 已经可用”；
- “12h 是唯一通过周期”（这是旧 MTF/无上下文口径；统一模型在 171257 快照是 4h/8h/12h，在 172623 复跑是 12h/24h）；
- “统一模型永远通过 4h/8h/12h”“auto 永远选 4h”（171257 快照如此；17:26Z 复跑是 12h/24h、auto 12h）；
- “已经完整实现 CIRL / 四格门控 / 在线可塑性”（未实现；统一模型是离线训练 + 独立留出 + 版本回退）；
- “24h 净收益为正所以可以交易”（171257 快照中 24h 方向准确率 0.4932 < 0.50，仍 rejected；172623 复跑中 24h 过门，但仍是单次留出）；
- “GPU 在所有显卡上都验证过”“CPU 和 GPU 一样快”（未验证/未测对比）；
- 把纸面 2 笔持仓（SOL long、BNB short）当作策略有效的证据。

一句话口径：**统一模型在 171257 演示快照中把过门 profile 从逐周期版的 1 个增加到 3 个（4h/8h/12h）；17:26Z 复跑为 2 个（12h/24h），过门集合会随数据窗口变化；仍是单次留出、小样本纸面记录，15m/5m 仍需改进，不保证盈利。**

## 5. 从空状态复现

环境：Windows、Python 3.12 + numpy + torch（CUDA 版见 `requirements-gpu.txt`；本机为 `torch 2.6.0+cu124`）、Node ≥ 22.5、两个仓库在同一父目录；`d01-cockpit-quant` 仓库根执行。

```powershell
# 1) 用独立状态根，避免污染默认状态
$env:D01_STATE_DIR = 'C:\deepseek-harness\demo-state'
$env:YUANSHI_PYTHON = 'C:\deepseek-harness\.venv\Scripts\python.exe'   # 不设也可能自动发现
# 2) 首次统一训练（缓存为空时抓 32 条序列，约 30–40s 取数 + 约 30s 训练；输出 passed_profiles 与 selected_profile）
.\scripts\yuanshi-unified-train.ps1
# 3) 启动 4h 纸面 runner（演示状态的目标为 +1% / -1% / 1h / 最多 4 笔；默认 2/1/24/40）
.\scripts\start-yuanshi-paper.ps1 -Timeframe 4h -ProfitPct 1 -LossPct 1 -Hours 1 -MaxTrades 4
# 4) 等待 1–2 个 tick 后查看
.\scripts\status-yuanshi.ps1
Get-Content "$env:D01_STATE_DIR\state\yuanxi\run\runner.log" -Tail 8
Invoke-WebRequest http://127.0.0.1:8787/health -UseBasicParsing
# 5) 停 runner（保留服务），再启动 Windows 应用查看元始页/统一模型效果
.\scripts\stop-yuanshi-paper.ps1 -KeepService
```

- 若不想占用默认端口：`-Port 8797`（或 `YUANXI_PORT`）；桌面应用固定探测 8787，因此桌面演示建议用 8787，或启动应用后手动把元始的 `baseUrl` 改到对应端口。演示状态使用 8787。
- **复跑结果会随数据窗口/缓存新鲜度变化**：17:26Z 用独立状态根 `clean-test`（无 active、复制过期演示缓存）、默认 `start-paper --engine unified --timeframe auto` 复跑，得到 `ys-unified-20261217-172623`，passed 仅 `12h`、`24h`，auto 选 `12h`，`train=29.3s / wall=41.4s / cacheHits=24 / fetchedPages=8`——不是复现 `4h/8h/12h`。从空缓存全新抓取、换时点或换状态根也会不同；`passed_profiles` 与 `selected_profile` 以本次输出为准。
- 第二次训练会命中缓存（32 hit、0 页），wall 约 29 秒；连续重训多个 profile 可能触发 Binance 418，等几分钟再试。
- 桌面应用运行时持有状态目录写锁；headless runner 需要同一把锁，二者不要同时以写实例运行。先跑完纸面并 `-KeepService` 停 runner，再开桌面应用；或只开桌面应用看状态。DSH 与桌面应用共用同一状态根时同理，只留一个写入方（见 [WINDOWS-APP.md](WINDOWS-APP.md) 6.2）。
- 用桌面应用重新从空状态跑时：应用默认只自动启动服务，不改 `engine`（默认 `ys`）；先按上面训练脚本把配置切到 `yuanshi`（通过 gate 后自动写入 `engine=yuanshi`、`timeframe` 为最快通过项），再用同一个 `D01_STATE_DIR` 启动应用；或直接使用预置的 `demo-state`。

## 6. 常见问题

| 现象 | 处理 |
| --- | --- |
| 元始页没有「统一模型效果」 | 当前状态没有统一模型（或 `engine` 仍为 `ys`/`mtf`）。先运行 `yuanshi-unified-train.ps1`，或使用 `demo-state`；`engine=yuanshi` 但没有模型时会显示空态 |
| 训练很慢或失败 | 首次需抓 32 条序列（30–40 秒）；Binance 418 限流时等待几分钟；检查 `dataErrors`、`service.log`；缓存命中后只训练约 28–30 秒 |
| `/health` 的 `device` 是 `cpu` | 当前 Python 是 CPU 版 torch 或 CUDA 不可用；`python -c "import torch; print(torch.__version__, torch.cuda.is_available())"`。装 cu124 版 torch，或接受 CPU 回退（较慢） |
| `passed_profiles` 与上次/文档不同 | 正常：gate 边缘的 profile 会随数据窗口/缓存增量变化（171257 为 4h/8h/12h；172623 复跑为 12h/24h）；看本次 `profiles[].reasons` 与 `selected_profile`，不要把某一快照的 active 集合当固定事实，也不要按未过门的周期交易 |
| 桌面应用显示“服务未连接” | 看 `<状态根>/state/yuanxi/run/app-service.log`；确认 `YUANSHI_PYTHON` 可用、8787 可达；详见 [WINDOWS-APP.md](WINDOWS-APP.md) 8 节 |
| 纸面 runner 起不来（状态目录被占用） | 桌面应用/DSH 正在写同一状态根；先关闭写入方，或改用独立 `D01_STATE_DIR`；不要把 runner 与桌面应用同时作为写实例 |
| 桌面应用只读 | 同一状态根被 DSH 内的 D-01 占用；先停 DSH 量化/退出 DSH 再接管写入，或用独立状态根 |
| 录屏打不开/画面不对 | 文件在 `docs/demo/yuanshi-unified-demo.mp4`（62 秒、2560×1440、H.264、约 1.1MB）；网页预览受限时下载后播放。4 张截图为 2560×1400/1440 PNG，同目录 |

## 7. 相关文档

- [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)：统一模型架构、训练、真实结果、GPU、缓存、接口、界面与限制。
- [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)：三步启动、训练、纸面、状态目录、常见问题。
- [WINDOWS-APP.md](WINDOWS-APP.md)：Windows 桌面应用、自动服务、打包、验证记录与故障排查。
- 演示产物：`docs/demo/`（`yuanshi-unified-demo.mp4` 与 `01`–`04` 四张截图）。
- [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)：legacy 逐周期 MTF 的上下文、结果与对比。
- [YUANSHI-INTEGRATION.md](YUANSHI-INTEGRATION.md)：legacy `engine=ys` 的 43 因子/8 小时模型与挑战者流程。
- [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)：无 GPU/CPU/macOS、规则引擎、`autoFallback`/`fallbackEngine` 与提示。
- [RELEASING.md](RELEASING.md)、[RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)：安装版、更新通道与 1.0.54 改动。
- [YUANSHI-MACRO.md](YUANSHI-MACRO.md)、[RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)：1.0.55 的元始训练室（宏观增强研究模型；65% 未达到，不改变线上 171257、不参与 paper）与发版说明。
- [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)、[RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)：1.0.56 的「上线与 7 天模拟盘」（独立研究账户、门控微调；warmup 为历史回放、当前 −6.59%、7 天最终结果未知；不改变主 D-01 paper/171257）与发版说明。
- 1.0.56 上线/模拟盘截图：docs/demo/19-macro-live-7days.png（已上线 t-20261217-191516、阈值 0.1928419、权益 93,410.26/−6.59%、acc 52.1%、hc 52.0%@31.1%/204、自进化 1 accepted、round 54.7%→69.5%、holdout 128；截图是 1.0.56 最终版前后真实 run 画面，非收盘/最终成绩）。

## 8. 1.0.57 更新：主引擎 engine=macro 与模型版本区

1.0.57 起，元始宏观模型接成 D-01 主引擎 **engine=macro**：当前主 config 已切到 engine=macro, timeframe=4h, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten，universe 只保留 BTC/ETH/SOL/BNB 四个宏观覆盖品种；主纸面已 reset 为 100,000、无仓无交易并 running（约 07:06Z→12-25 07:06Z；goals 999/999/168h/99999）。主引擎只吃 source='live' 的宏观 live 预测（warmup 永不进主交易信号），仅高置信（highConf && confidence>=0.1928419）且 deploy.active 才生成信号；下一 4h/8h 边界 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z），主纸面下一 tick 起使用，实际以 state 为准；截至 07:07Z 主纸面 signals/trades 仍为 0。**这是主纸面，不是实盘；实盘未启用**（无交易所密钥、	rading.mode=paper、无真实下单；同一 engine=macro 实盘路径已接，但不能写成“已实盘/已赚钱”）。

模型版本区现在分两组：统一 3 个 ys-unified-*（171257 仍是 unified active，但主 config 已不是 yuanshi，切回才用 171257）与宏观组（当前部署 ys-macro-ft-20261218-064452 active；baseline 191405、历史 t-191516 archived；无统一 promote 按钮，由 deploy/微调门控管理）；engine=macro 时统一效果卡隐藏。截图：docs/demo/21-macro-main-engine-models.png（模型版本区）、docs/demo/22-macro-main-paper-running.png（主纸面运行，随后补）。独立元始宏观模拟盘仍在跑（pid 12580、warmup 656/656/96、eq 99,691.57/−0.31%、acc 56.10%、hc 57.76%@17.68%/116、经验 656）；它是独立 experiment/experience 账户，与主 paper 两本账；微调晋升→deploy 更新→主引擎下一 tick 用新版本；主纸面/实盘真实成交未回灌 experience；65% 仍未达；warmup 是历史回放，7 天最终未知。详见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)、[RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)。
## 9. 1.0.58 更新：全量模型 v2、手动部署/回退、设置入口与版本清理

1.0.58 的当前部署是 **full v2 ys-macro-20261218-081830**（341 维 / 440,354 参数；含 133 维中国术数/历法、上下文 45、衍生品 17、额外宏观 30；阈值 .20618413），模型版本区宏观组 4 个（full active；191405 baseline、t-064452、t-191516 archived）；archived 行有「部署 / 回退到此版本」（回退=deploy 旧版本，无单独 rollback 路由；按 sidecar 自动切阈值；主引擎下一 tick、loop 下一 live 边界生效；运行中 loop 不因 deploy 重启）。真实对照（base/no-cn/full）与诚实结论（65% 未达、full 非全面优、术数无科学证据、单次 3-seed）见 [YUANSHI-ALL.md](YUANSHI-ALL.md)。当前 loop 新 run 08:25:39Z、pid 42032（ends 12-25 08:25:39Z）；warmup 历史回放 656/176、eq 100,886.86（+0.89%）、acc 59.15%、hc 66.39%@36.74%（241）——full 训练见过部分段，非干净未来样本外，不能当 65% 达标；主纸面仍 100,000/0 交易，08:00Z 首 8 条 live 全低于阈值（highConf 0/traded 0，不是故障），下一 12:00Z（本地 20:00）full 生效、是否开仓未知；**实盘仍未启用**（无密钥、paper）。行情/驾驶舱不再显示 3.8.4；设置页新增元始入口；无 live/低置信/版本切换改灰显。截图：docs/demo/23-macro-full-rollback.png、24-market-no-v384.png、25-cockpit-no-v384.png（lead 随后落盘）。详见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)。