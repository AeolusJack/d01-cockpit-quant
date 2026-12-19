# 运行环境与回退

> 2026-12-18 · 对应桌面 1.0.54 起的行为。相关：[快速开始](YUANSHI-QUICKSTART.md) · [统一模型](YUANSHI-UNIFIED.md) · [发版手册](RELEASING.md) · [Windows 桌面应用](WINDOWS-APP.md) · [演示](YUANSHI-DEMO.md)。
>
> 本文说明三件容易混在一起的事：推理/训练用 GPU 还是 CPU；没有模型信号时用不用经典规则；以及 macOS、无 GPU、没有 torch 这类机器上怎么跑。旧 `ys` / `mtf` 模型仍走 CPU，不属于这里的 GPU 路径。

## 1. 先分清两层

| 层 | 管什么 | 配置 | 默认 |
| --- | --- | --- | --- |
| 设备 | 统一模型在 GPU 还是 CPU 上训练/推理 | `YUANSHI_DEVICE=auto\|cuda\|cpu`；服务 `--device`；桌面/脚本环境变量 | `auto`：有可用 CUDA 就用 NVIDIA GPU，没有就用 CPU |
| 回退 | 模型引擎（`yuanshi`/`mtf`/`ys`）没有有效模型信号时，新开仓听谁的 | `yuanxi.autoFallback`、`yuanxi.fallbackEngine`；元始页「运行与回退」；`POST /d01/api/yuanxi/config` | `autoFallback=true`，`fallbackEngine=rules`：回退经典 D-01 规则 |

两层互不替代：

- 没有 GPU 或强制 CPU，仍然跑统一模型（`yuanshi`），只是慢一些；**CPU 不是切换到规则引擎的条件**。
- 有 GPU 但模型服务没启动、没有 active 模型、或当前没有有效预测时，才轮到回退层决定：用经典规则继续开仓（`rules`），或不开新仓（`flat`）。
- 想完全不想要模型（例如没装 torch、只想用原来的规则策略），把 `yuanxi.engine` 设为 `rules`。此时模型服务/GPU 只作参考，不参与决策。
- `YUANSHI_DEVICE` 只影响统一模型（`engine=yuanshi`）；旧 `engine=ys`、`engine=mtf` 仍用 CPU，`/health` 的 `legacy_device` 为 `cpu`。

## 2. 场景速查

下表中“默认行为”指桌面 1.0.54、`yuanxi.enabled=true`、`engine` 保持默认 `yuanshi` 的情况。旧配置里 `engine=unified` 仍能读，会归一化为 `yuanshi`。

| 场景 | 模型怎么跑 | 默认行为 | 怎么配置 | 界面提示 | 注意 |
| --- | --- | --- | --- | --- | --- |
| NVIDIA 显卡 + CUDA 版 torch | 统一模型在 CUDA 上训练/推理；`/health`：`device=cuda`、`cuda_available=true`、有 `gpu_name` | 默认 GPU；有 active 统一模型时用它，无模型信号时回退 `rules` | 不需要设置；`YUANSHI_DEVICE=auto` 即可 | 元始页显示 GPU/CUDA 与当前引擎 | GPU 只在本次验证过的显卡/驱动（RTX 4060 Ti + torch 2.6.0+cu124）上测过 |
| 无 NVIDIA / AMD / Intel 核显 / 无独显（装了 CPU 版 torch） | 统一模型在 CPU 上训练/推理；`/health`：`device=cpu`、`cuda_available=false`、`gpu_name=null` | 自动回退 CPU，**仍跑统一模型**；慢一些；无模型信号时回退 `rules` | 不需要设置，或明确 `YUANSHI_DEVICE=cpu` | 元始页/设置提示“无 CUDA，已使用 CPU”一类 | CPU 不是切到规则引擎；可用功能不缩水，耗时变长 |
| 有 GPU 但想省电/避开驱动问题 | CPU | 同上 | `YUANSHI_DEVICE=cpu`（传给服务/桌面/脚本的环境变量） | 提示“已强制使用 CPU” | 显存占用为 0；训练/推理明显慢于 GPU |
| 有 CUDA 但想强制 GPU | CUDA | 用 GPU；CUDA 不可用或 torch 是 CPU 版时不会静默按 GPU 算 | `YUANSHI_DEVICE=cuda` | 若 CUDA 不可用，按服务当前行为告警/报错；看 `/health` 与 `service.log` | 先确认 `torch.cuda.is_available()`；失败时改回 `auto` 或装 CUDA 版 torch |
| 没有 torch / 不想要模型，只要经典策略 | 不需要模型推理；模型服务/GPU 只作参考 | `engine=rules`：新开仓走经典 D-01 规则策略；元始页的模型卡片可能为空或显示未连接 | `yuanxi.engine=rules`（元始页「运行与回退」或 `POST /d01/api/yuanxi/config`，或配置文件） | 提示“规则引擎：不使用模型预测”一类 | 规则策略由 D-01 自身执行；这不等于“模型没训练成功”，是主动选择 |
| 模型服务未启动 / 服务不可用 | 无模型信号 | `autoFallback=true` → 按 `fallbackEngine`：`rules`（默认）用经典规则，或 `flat` 不开新仓 | `yuanxi.autoFallback`、`yuanxi.fallbackEngine`；元始页「运行与回退」 | 提示“模型不可用，已回退 rules / flat” | 服务恢复、重新有有效预测后自动切回模型，不需要手动改配置 |
| 服务在，但没有 active 模型 / 没有有效预测（过期、边界错、全部 skipped、当前不是入场窗口等） | 无模型信号 | 同上，回退 `rules` 或 `flat`（看 `fallbackEngine`） | 同上 | 提示当前无有效模型信号与回退方向 | 先看 `/health` 的 `unified_active`、`unified` 状态与 runner/服务日志；有旧 active 时旧策略保留 |
| `autoFallback=false` | 无模型信号 | 不回退、不切规则；保持不开新仓（`flat` 行为） | `POST /d01/api/yuanxi/config` 设 `{"autoFallback": false}` | 提示“自动回退已关闭：无模型信号时不开新仓”一类 | 想彻底不受模型影响，用 `engine=rules`；`autoFallback=false` 只是不自动用规则 |
| macOS | 没有 Windows 安装版；统一模型在 CPU 上跑（`auto` → CPU） | 用 DSH 插件，或在仓库里用 `.sh` 脚本 + CPU 版 torch 跑纸面/训练；回退规则相同 | `YUANSHI_DEVICE=auto`（或 `cpu`）；`engine=yuanshi`/`rules` 等同理 | 元始页按 `/health` 显示 CPU；macOS 无标题栏更新 pill | 不要下载 Windows Setup；旧 `apps/desktop` macOS 开发构建是另一条线（1.0.6），不是 1.0.54 Windows 安装版 |
| 只有 Windows，但没装 Python/torch | 无模型信号 | 可以打开应用/用规则引擎；窗口不因缺 Python 卡住；默认回退 `rules` | `engine=rules` 可长期不用模型；要模型则装 Python 3.12 + torch/numpy，或设 `YUANSHI_PYTHON` | 元始页显示服务未连接/缺 Python 的提示；回退提示说明当前用 rules/flat | 桌面安装包不内嵌 Python/torch；旧 `ys`/`mtf` 还需要 torch（CPU） |

## 3. 设备：GPU、CPU 与验证

### 3.1 取值

- `YUANSHI_DEVICE=auto`（默认）：`torch.cuda.is_available()` 为真就用 CUDA，否则 CPU。NVIDIA 显卡 + 支持 CUDA 的 torch 才走 GPU；只有 NVIDIA 驱动、没有 CUDA 版 torch 仍会走 CPU。
- `YUANSHI_DEVICE=cpu`：强制 CPU。统一模型仍可训练/推理，`peak_gpu_memory_mb` 为空；适合没有独显、显存不足、驱动不稳或想省电的机器。
- `YUANSHI_DEVICE=cuda`：要求 GPU；CUDA 不可用时不会悄悄算成 GPU，按服务当前行为告警或报错。看 `/health` 的 `device`、`cuda_available` 与 `service.log`/`app-service.log` 后再决定改 `auto` 还是装 CUDA 版 torch。
- 优先级：服务命令行 `--device` > `YUANSHI_DEVICE` > `auto`。一键脚本不单独提供 `--device`，用环境变量；桌面应用不设 `YUANSHI_DEVICE` 时由服务自选，设了会传给子进程。
- 只影响统一模型（`engine=yuanshi`）。YS/MTF legacy 固定 CPU。

### 3.2 怎么确认

```powershell
# 服务在跑时（默认端口 8787）
Invoke-RestMethod http://127.0.0.1:8787/health |
  Select-Object device, unified_device, legacy_device, cuda_available, gpu_name, torch_version, torch_cuda_version, unified_active

# 当前解释器的 torch 情况
python -c "import torch; print(torch.__version__, torch.cuda.is_available(), torch.version.cuda)"
```

| 字段 | 含义 |
| --- | --- |
| `device` | 统一模型实际生效设备：`cuda` 或 `cpu` |
| `unified_device` | 同上（明确给统一模型用） |
| `legacy_device` | 旧 `ys`/`mtf` 的设备，固定 `cpu` |
| `cuda_available` | 当前 torch 是否能看见可用 CUDA |
| `gpu_name` | 可用时的显卡名；没有则为 `null` |
| `torch_version` / `torch_cuda_version` | 当前 Python 环境的 torch 版本与 CUDA 编译版本（如 `2.6.0+cu124` / `12.4`） |
| `unified_active` | 当前 active 的 profile 数量（不是版本号；版本看 `/v1/unified/models`） |
| `unified_training` | 是否有统一训练在跑 |

- 页面上看元始页的“统一模型效果”顶栏：有 CUDA 时显示 `GPU · CUDA` 一类标签，CPU 时显示 `CPU`；`/health` 与界面不一致时，以 `/health` 和 `service.log` 为准。
- 提示语只说明当前实际状态，例如“未检测到 CUDA，已使用 CPU”“已强制使用 CPU”“当前为规则引擎，不使用模型预测”“模型无有效信号，已回退到 rules/flat”“自动回退已关闭”。具体文案以 1.0.54 界面为准；含义与本文表格一致。
- 桌面应用重启后如果“服务未连接”，先看 `<状态根>\state\yuanxi\run\app-service.log` 的 Python 查找、torch/numpy 导入与 `healthy ... device=...` 行。

### 3.3 耗时能期待什么

- 已有实测：合成 8-profile 小数据 CUDA 训练约 22.1 秒、CPU 约 47.3 秒；真实默认数据的 GPU 训练约 28–30 秒，首次全量 wall 约 60 秒（含抓取约 30–40 秒），缓存命中约 29 秒。
- CPU 跑真实默认数据 8 个 profile 的耗时没有单独基准，会比 GPU 长；机器核数、历史根数、缓存冷热都会影响，不要把上面的数字当成承诺或硬门槛。
- 首次统一训练要抓 32 条历史序列，可能遇到 Binance 418；与 GPU/CPU 无关。缓存目录在 `<状态根>/state/yuanxi/cache/bars`。
- 统一模型在无 GPU 机器上仍输出同样的预测格式；区别是训练/推理更慢、显存为 0。旧 `ys`/`mtf` 的耗时口径不变。

## 4. 回退：`rules`、`flat` 与 `autoFallback`

`engine` 的取值：

| 值 | 含义 | 用不用模型信号 | 设备 |
| --- | --- | --- | --- |
| `yuanshi`（出厂默认） | 统一模型；按当前 `timeframe`/`horizonBars` 取 active 版本 | 有有效预测时用；没有则按回退配置 | 统一模型 GPU 优先，CPU 可回退 |
| `macro`（1.0.57 新增；当前主 config 已切到它；1.0.58 当前部署 full `ys-macro-20261218-081830`，341 维/440,354 参数） | 元始宏观模型（full v2）；deploy 指向的 `ys-macro-*`，只吃 `source="live"` 高置信预测；warmup 不进主交易信号 | `engine=macro` 时主 D-01 纸面/实盘使用宏观模型；无 live/非高置信不新开（`stalePolicy=flatten`，当前 `autoFallback=false`、`fallbackEngine=flat`，不回退 rules） | 宏观 loop 训练/推理走 CUDA/CPU；不依赖 `YUANSHI_DEVICE` 的 yuanxi 服务 |
| `mtf`（legacy） | 逐周期模型；按 `(timeframe, horizonBars)` 取 active | 同上 | CPU |
| `ys`（legacy） | 43 因子、1h bar、8h 持有永续模型 | 同上 | CPU |
| `rules` | 经典 D-01 规则策略 | 不用模型（模型服务/GPU 仅参考） | 不涉及统一模型设备 |

回退发生在模型引擎没有有效模型信号时，包括：模型服务不可用/未启动、当前 profile 没有 active 版本、预测全部无效或 `skipped`、当前不在有效窗口、活跃模型版本缺失等。此时：

- `autoFallback=true`（默认）且 `fallbackEngine=rules`（默认）：新开仓/方向来源回退到经典 D-01 规则策略；模型恢复并重新给出有效预测后自动切回模型。
- `autoFallback=true` 且 `fallbackEngine=flat`：不开新仓；已有仓位按 D-01 原有风控与止损/目标管理。模型恢复后自动恢复。
- `autoFallback=false`：不回退到规则；模型无信号时保持不开新仓（`flat` 效果）。适合只愿意在模型有信号时交易、不想让规则接手的情况。
- `engine=rules`：从头到尾用经典规则，不看模型信号，也不需要等模型恢复。适合没有 torch、没有 GPU、模型长期未训练，或就是想用原策略的机器。

**回退不会清理账户或持仓记录**。已有仓位继续由 D-01 现有的风控、止损/目标和账本管理；回退改变的是无模型信号时新的开仓来源。`flat` 只是不开新仓。若模型侧 `stalePolicy=flatten` 触发，仍按原有过期处理规则；具体到某一轮，先看元始页提示和 runner 日志里的决策原因。

配置方式（三选一，保存后当前 runner/下一次刷新生效；运行中的纸面会话以界面提示与日志为准）：

```powershell
# 元始页「运行与回退」控件：选引擎、是否自动回退、回退到 rules/flat
# 或用配置接口（baseUrl 默认 http://127.0.0.1:8787，按实际 Host 地址/端口调整）
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8787/d01/api/yuanxi/config `
  -ContentType 'application/json' `
  -Body '{"engine":"yuanshi","autoFallback":true,"fallbackEngine":"rules"}'
# 只跑规则、不用模型
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8787/d01/api/yuanxi/config `
  -ContentType 'application/json' -Body '{"engine":"rules"}'
```

- 也可以直接改 `<状态根>/state/config.json` 的 `yuanxi.engine`、`yuanxi.autoFallback`、`yuanxi.fallbackEngine`（应用/服务重读配置后生效；改前备份，别在运行中手改账本）。DSH 里 Host 端口以实际面板地址为准，上例的 8787 是独立服务常见端口。
- 一键脚本：`start-yuanshi-paper.ps1 -Engine yuanshi|mtf|ys|rules`（默认 `yuanshi`；旧值 `unified` 仍接受并归一化为 `yuanshi`）；跨平台 `node scripts/yuanshi-control.mjs start-paper --engine yuanshi|mtf|ys|rules`。脚本没有单独的 fallback 参数；`autoFallback`/`fallbackEngine` 用元始页、配置接口或 `config.json` 设置。
- 出厂默认：`yuanxi.enabled=false`（未启用时旧策略与账本行为不变）；启用后默认 `engine=yuanshi`、`autoFallback=true`、`fallbackEngine=rules`。旧配置里仍是 `engine=ys` 的，继续按旧值运行；旧 `engine=unified` 读入后归一化为 `yuanshi`。`rule`/`rules` 相关界面名称见元始页「运行与回退」。
- 规则引擎回退到的是 D-01 自己的经典规则/组合逻辑（原来未启用 YUANSHI 时使用的那套）；不是另一个外部模型服务，也不下载新模型。

## 5. macOS、Windows 与安装版

- Windows 安装版只有 `win32-x64`：1.0.53、1.0.54、1.0.55、1.0.56、1.0.57、1.0.58 都是 `D-01-Cockpit-Setup-<version>.exe`；1.0.51 是旧便携 zip。安装版支持应用内更新（标题栏更新 pill），便携版不支持。
- macOS 没有 1.0.53/1.0.54/1.0.55/1.0.56/1.0.57/1.0.58 的安装包。macOS 上用 DSH 插件（DSH 1.x），或者在仓库根目录用同名 `.sh` 脚本（`scripts/start-yuanshi.sh`、`scripts/start-yuanshi-paper.sh`、`scripts/yuanshi-unified-train.sh` 等）配合 CPU 版 torch 运行。`YUANSHI_DEVICE=auto` 在 Apple Silicon/Intel Mac 上会选 CPU（没有 CUDA）；训练/推理可用但慢；旧 `ys`/`mtf` 本来就是 CPU。
- macOS 的安装包/DMG 不在本次 1.0.54 的 Windows 发布范围内；`apps/desktop` 的 `npm run dmg` 是旧的 macOS 开发构建线（1.0.6），不要和 Windows 1.0.54 的版本号、更新通道混在一起。macOS 上不要下载 `D-01-Cockpit-Setup-*.exe`。
- Windows 上不装模型也能用：没有 Python/torch 时应用仍能打开，元始页显示服务未连接；`engine=rules` 或默认 `autoFallback`（`rules`）让经典规则继续工作。要跑统一模型，装 Python 3.12 + numpy + torch（CPU 版即可；有 NVIDIA 显卡时可用 CUDA 版 `torch 2.6.0+cu124`），或用 `YUANSHI_PYTHON` 指向已有环境。
- 桌面应用的 Python 查找顺序、自动服务、状态根与只读锁见 [WINDOWS-APP.md](WINDOWS-APP.md) 第 4、6 节；安装与更新见第 11–14 节。发版操作见 [RELEASING.md](RELEASING.md)。

## 6. 常见问题

**`/health` 的 `device=cpu`、`cuda_available=false`，但我有 NVIDIA 显卡**

当前 Python 用的是 CPU 版 torch，或 CUDA 驱动/显存不可用。先看 `python -c "import torch; print(torch.__version__, torch.cuda.is_available())"`；装 CUDA 版 torch（`requirements-gpu.txt` 或 `torch==2.6.0+cu124`）。暂时不想折腾就继续用 CPU，统一模型仍能跑，只是慢；不要因为 CPU 就把引擎改成 `rules`——那是两回事。

**设了 `YUANSHI_DEVICE=cuda` 但没生效/报错**

先确认设置传到了服务进程：桌面要重启应用或设用户级环境变量；脚本当前终端设 `$env:YUANSHI_DEVICE='cuda'` 再运行。`/health` 的 `device`/`cuda_available` 与 `service.log` 会给实际结果。CUDA 不可用时改回 `auto` 或 `cpu`，或装对应 CUDA 版本的 torch；旧 `ys`/`mtf` 不会因为设了 `cuda` 而用 GPU。

**模型服务没启动 / 元始页“服务未连接”，策略会怎样**

`engine` 为 `yuanshi`/`mtf`/`ys` 且 `autoFallback=true` 时，按 `fallbackEngine` 回退：`rules` 用经典规则继续，`flat` 不开新仓。`autoFallback=false` 时不开新仓。元始页 banner 与 runner 日志会标出当前回退方向。要长期不用模型，直接把 `engine` 设为 `rules`。

**模型还没训练（没有 active 统一模型），会回退吗**

会。`engine=yuanshi` 且当前 profile 没有 active 时属于“无有效模型信号”，按 `autoFallback`/`fallbackEngine` 处理；`autoFallback=false` 则不开新仓。要训练就运行 `yuanshi-unified-train.ps1`；无 GPU 时用 CPU 训练即可（较慢）。有旧 active 时会保留旧 active，不会因新训练失败被清空。

**回退到 rules 或 flat，已有仓位会被平掉吗**

回退本身不会清仓或改账本；已有仓位继续走 D-01 的风控、止损/目标和账本。`rules` 决定新开仓来源，`flat` 只禁止新开仓。模型侧的过期处理（`stalePolicy`）与既有风控仍按原规则生效；拿不准时先在纸面观察一轮日志。

**`autoFallback=false` 和 `engine=rules` 有什么区别**

`autoFallback=false` 仍选择模型引擎（`yuanshi`/`mtf`/`ys`），只是模型没信号时不用规则接手，选择空仓等待模型恢复；模型恢复后自动继续。`engine=rules` 从一开始就不使用模型，始终由经典规则决策，不等待模型。两者都不要求服务必须运行。

**找不到 Python / torch / numpy**

桌面应用不内嵌 Python/torch；设 `YUANSHI_PYTHON` 指向带 `torch`、`numpy` 的解释器，或按 [WINDOWS-APP.md](WINDOWS-APP.md) 4.3 的查找顺序处理。只跑 `rules` 不需要它们；要跑统一模型则需要。CPU 版 torch 即可跑（较慢），CUDA 版更快。

**Mac 上能跑统一模型吗**

能，用 DSH 插件或 `.sh` 脚本 + CPU 版 torch；`YUANSHI_DEVICE=auto` 会选 CPU。没有 Windows 安装包/DMG 更新。GPU 路径（CUDA）只在 NVIDIA + Windows 上验证；Mac 的 MPS 不在本次支持范围。

**回退是否影响已有模型文件、缓存和训练**

回退只影响运行时的信号来源，不改注册表、active map、模型文件或历史缓存。重新训练统一模型仍用 `yuanshi-unified-train.ps1`；训练版本仍是 `ys-unified-*`；`engine` 命名与模型版本命名是两回事（见 [RELEASING.md](RELEASING.md) 第 1 节、[YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 第 1 节）。

**结果与限制**

模型结果来自单次历史留出与少量纸面记录，不保证盈利；15m/5m 仍为 `rejected`，不是可交易周期；回退到规则策略也不保证盈利。`engine=rules` 是使用 D-01 原有规则，不是新的收益证明。完整结果见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 第 6、14 节。

## 7. 1.0.54 实测记录

测试机器：Windows 10 x64，RTX 4060 Ti 16GB，驱动 560.94，`torch 2.6.0+cu124`；安装版 1.0.54（最终构建 SHA-256 `BA730C94…`）；默认状态根 `C:\Users\peng\.dsh\d01-quant`，active `ys-unified-20261217-171257`。

- **无 CUDA → CPU**：以 `CUDA_VISIBLE_DEVICES=-1` 隐藏显卡、`YUANSHI_DEVICE=auto` 启动安装版。`/health`：`device=cpu`、`cuda_available=false`、`gpu_name` 为空、`unified_active=3`。元始页提示“未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行”，统一模型卡“设备”显示 `CPU`，运行与回退“推理设备”显示 `CPU（无 CUDA）`；8 周期表与 `ys-unified-20261217-171257` 正常显示。截图 [demo/11-cpu-no-cuda.png](demo/11-cpu-no-cuda.png)。这轮没有单独跑 CPU 训练计时，也没有真实的无 GPU 机器；无 CUDA 是用隐藏显卡模拟的。
- **强制 CPU**：`YUANSHI_DEVICE=cpu`（显卡可见）启动。`/health`：`device=cpu`、`cuda_available=true`。提示“检测到 CUDA，但当前被强制使用 CPU”，推理设备 `CPU（已强制）`。截图 [demo/14-cpu-forced.png](demo/14-cpu-forced.png)。
- **恢复 GPU**：去掉以上环境变量重启后，`/health`：`device=cuda`、`cuda_available=true`、`gpu_name=NVIDIA GeForce RTX 4060 Ti`、`unified_active=3`；元始页 `GPU · CUDA 运行中`、`引擎 yuanshi`、`统一模型版本 ys-unified-20261217-171257`。截图 [demo/15-gpu-yuanshi-final.png](demo/15-gpu-yuanshi-final.png)。
- **`engine=rules`**：在元始页“运行与回退”把运行引擎改成 `rules` 并保存；配置文件写入 `engine=rules`；元始页提示“当前为经典规则策略引擎（yuanxi.engine=rules）”，不显示统一模型卡与 CPU 提示；再切回 `yuanshi` 保存后恢复。截图 [demo/12-rules-engine.png](demo/12-rules-engine.png)。
- **回退 rules**：模型引擎为 `yuanshi`、`autoFallback=true`、`fallbackEngine=rules`，手动停掉 YUANSHI 服务后，元始页提示“当前没有可用模型信号，已自动回退到经典规则策略 · 原因：服务不可用”；重启应用、服务恢复后提示消失。截图 [demo/13-fallback-rules.png](demo/13-fallback-rules.png)。
- **自动化测试覆盖、未逐一手工验证的项目**：`fallbackEngine=flat`、`autoFallback=false`、`engine=unified` 旧值归一化、`rules` 不调用模型、mtf/ys 的 fallback 分支由 `tests/yuanxi-mtf.test.mjs`、`tests/yuanxi-provider.test.mjs`、`tests/yuanxi-ui.test.mjs` 等覆盖（本轮 YUANSHI 测试 113/113）。没有在缺少 Python/torch 的机器上实测“无 Python/torch 提示与恢复”，也没有 macOS 实机测试；macOS 路径按 DSH/`.sh` 脚本与 CPU 版 torch 的既有代码与文档说明为准。`engine=ys`/`mtf` 的 CPU 运行沿用之前验证，本轮未重跑真实推理。
