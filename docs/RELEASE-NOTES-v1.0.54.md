# D-01 Cockpit v1.0.54

2026-12-18 · Windows x64 安装版（应用内更新）

这次版本主要处理三件事：统一模型引擎改名 `yuanshi`，元始页增加运行与回退设置，以及没有 NVIDIA 显卡 / macOS / 不想用模型时的运行说明与提示。模型版本号 `ys-unified-*` 不变。

## 安装与更新

- 已装 1.0.53：打开应用，等标题栏更新 pill 出现，或点一下「检查更新」；发现新版本后点击下载，下载完成会自动重启安装。升级只替换程序目录，状态根里的模型、缓存、纸面账本与配置不动。
- 新装：从 Release 资产下载 `D-01-Cockpit-Setup-1.0.54.exe`（本机桌面与「下载」也各有一份），双击安装；按用户安装，不需要管理员。安装包 **115,406,677 字节**，SHA-256 `BA730C949F4BE1FD5318A623E574FC7ADB203DA57B3F84475C6A2086A7DD9FDC`；blockmap 121,327 字节；`latest.yml` 的 `sha512` 为 `wFafHLhtol2e6ty7g+VreaDNLZKIJ7R5uwVtHPxSoYVmWFyd2o6ez3SXoAM0wntp9jq7dCINmNO7b4JFTT26Fg==`，`releaseDate` 为 `2026-12-17T18:16:01.489Z`。Release：https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.54 。
- 1.0.51 便携包（zip/文件夹）不参与应用内更新；要继续用便携方式就手动换新版目录，或改装 1.0.54 安装版。
- 旧版 1.0.53 安装包保留，供手动重装；客户端不支持降级。

## 本版改动

**引擎命名：统一模型引擎叫 `yuanshi`**

- `yuanxi.engine` 的取值现在是 `yuanshi`（统一模型，默认）、`mtf`（逐周期，旧）、`ys`（旧 8 小时模型）、`rules`（经典规则）。
- 旧配置里的 `engine=unified` 仍能读入，运行时会归一化成 `yuanshi`，不需要手改旧配置；全新默认是 `yuanshi`。
- 统一模型版本前缀保持 `ys-unified-*`（如 `ys-unified-20261217-171257`），模型文件/注册表/API 路径 `/v1/unified/*`、`kind:"unified"`、`yuanshi-unified-train.ps1` / `train-unified` 命令名不变。界面显示会区分“引擎 yuanshi”和“统一模型版本 ys-unified-…”。
- 元始页、训练脚本、`yuanshi-control.mjs`、`start-yuanshi-paper.ps1` 的默认引擎都是 `yuanshi`；旧 `unified` 作为别名仍接受。

**运行与回退**

- 元始页新增「运行与回退」控件和提示条：可以看到当前引擎、实际使用的设备（GPU/CPU）、是否会自动回退、无信号时回退到 `rules` 还是 `flat`。
- 默认 `yuanxi.autoFallback=true`、`yuanxi.fallbackEngine=rules`。模型引擎（`yuanshi`/`mtf`/`ys`）没有有效模型信号（服务未启动、没有 active 模型、没有有效预测等）时，新开仓回退到经典 D-01 规则；`fallbackEngine=flat` 则不开新仓。模型恢复有效信号后自动切回模型。
- `autoFallback:false`：不回退规则，无模型信号时保持空仓等待。
- `engine:rules`：直接用经典规则策略，不使用模型预测；适合没有 torch、没有 GPU 或只想用原策略的机器。
- 配置方式：元始页「运行与回退」，或 `POST /d01/api/yuanxi/config` 传 `{engine, autoFallback, fallbackEngine}`。脚本的 `-Engine` 支持 `yuanshi|mtf|ys|rules`，默认 `yuanshi`。

**无 GPU、CPU、macOS**

- 统一模型默认 `YUANSHI_DEVICE=auto`：有可用的 NVIDIA CUDA 就用 GPU，没有就自动用 CPU；`YUANSHI_DEVICE=cpu` 强制 CPU，`cuda` 要求 GPU。CPU 上仍跑统一模型（可训练、可推理，较慢），**CPU 不是切换到规则引擎的条件**。
- 旧 `ys`/`mtf` 仍走 CPU。
- 元始页会提示当前设备与回退状态：例如未检测到 CUDA 已用 CPU、强制 CPU、规则引擎、回退 rules/flat、自动回退已关闭。判断以 `/health` 的 `device`、`cuda_available`、`gpu_name` 与界面提示为准。
- macOS 没有 Windows 安装版；用 DSH 插件或仓库 `.sh` 脚本 + CPU 版 torch，统一模型默认走 CPU。不要下载 Windows Setup。

**文档**

- 新增 [RELEASING.md](RELEASING.md)：安装包、`latest.yml`、GitHub Release、应用内更新的发版步骤、检查清单和常见失败。
- 新增 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)：GPU/CPU/无 GPU/macOS/规则引擎/回退的场景表、配置和提示。
- 统一模型、快速开始、演示、MTF/YS legacy、README 与 Project-YUANSHI 文档同步了 `engine=yuanshi`、回退与无 GPU 说明。1.0.53 的演示截图保留，截图里的旧引擎标签不当作 1.0.54 界面；新版提示以 1.0.54 实机为准。

## 验证

- 1.0.52 → 1.0.53 的应用内更新已在 1.0.53 发布时实测（15:52:31Z 点击 → 下载 → 重启安装 → 新进程 1.0.53，状态与模型保留；详见 [WINDOWS-APP.md](WINDOWS-APP.md) 第 13 节）。本版沿用同一更新通道与 `latest.yml` 流程。
- 1.0.53 → 1.0.54 更新实测（Windows，本机默认状态根，已装 1.0.53）：02:12:33 点「检查更新」→ 02:12:35 发现 `v1.0.54`；02:12:38 点「点击更新」→ 02:12:53 下载完成（约 15 秒，含 blockmap 分段）→ 02:12:55 `quitAndInstall` 启动 Setup → 02:13:04 重启为 1.0.54（`updater ready: current=1.0.54`）→ 02:13:09 CUDA 服务 healthy（1641ms）→ 02:13:10 `up-to-date`。重启后 `device=cuda`、`unified_active=3`、`ys-unified-20261217-171257`、2 笔持仓与 4 条预测保留；`unified/` 模型目录与 registry 未改。1.0.53 旧界面截图 08、更新后 09、10 已放 `docs/demo/`。
- 第一次 1.0.54 构建后发现 CPU 运行时卡片“设备”仍显示模型训练时的 `GPU · CUDA`，已改为优先显示当前运行设备（CPU），训练设备放到 tooltip（`训练设备`）；最终重建版（exe 115,406,677 / SHA-256 `BA730C94…`）已替换 Release 资产，并在本机静默重装后复验：`app.getVersion()=1.0.54`、pill `v1.0.54 · 已是最新`、`/health device=cuda`、`unified_active=3`、`引擎 yuanshi`、`统一模型版本 ys-unified-20261217-171257`。1.0.53→1.0.54 的更新实测用的是第一次 1.0.54 构建；两次构建只差 UI 运行设备显示与相应测试，版本号同为 1.0.54，所以最终版用静默重装（同版本不会被已装客户端当更新，见 [RELEASING.md](RELEASING.md)）。
- 设备与回退实测（本机 Windows，RTX 4060 Ti 16GB）：`CUDA_VISIBLE_DEVICES=-1` 隐藏显卡 + `--device auto` 启动服务 → `/health` 为 `device=cpu`、`cuda_available=false`、`unified_active=3`，元始页提示“未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行”，设备显示 `CPU（无 CUDA）`，截图 [11-cpu-no-cuda.png](demo/11-cpu-no-cuda.png)；`YUANSHI_DEVICE=cpu`（显卡可见）→ `device=cpu`、`cuda_available=true`，提示“检测到 CUDA，但当前被强制使用 CPU”，截图 [14-cpu-forced.png](demo/14-cpu-forced.png)；恢复默认后 `/health` 回到 `device=cuda`、`cuda_available=true`、`gpu_name=NVIDIA GeForce RTX 4060 Ti`，截图 [15-gpu-yuanshi-final.png](demo/15-gpu-yuanshi-final.png)。CPU 推理/训练本轮只核对了服务健康与现有服务端 CPU 测试，没有单独重跑真实 CPU 训练计时。
- `engine=rules`：在元始页把运行引擎设为 `rules` 并保存，配置写入 `{engine:"rules"}`，提示“当前为经典规则策略引擎（yuanxi.engine=rules）”，统一模型卡与 GPU 提示不显示，截图 [12-rules-engine.png](demo/12-rules-engine.png)；再切回 `yuanshi`，保存后恢复模型卡与 CPU 提示。`autoFallback` 实测：停掉模型服务后，元始页提示“当前没有可用模型信号，已自动回退到经典规则策略 · 原因：服务不可用”，截图 [13-fallback-rules.png](demo/13-fallback-rules.png)；重启应用后模型服务恢复、回退提示消失。`fallbackEngine=flat` 与 `autoFallback=false` 由平台/UI 自动化测试覆盖（本轮未逐一手工截图）；旧配置 `engine=unified` 在升级后的第一次渲染中仍被识别为 `yuanshi`，不需要手改。
- 模型数据仍是 2026-12-17 的真实结果（171257 快照：`4h/8h/12h` 通过；17:26Z 复跑：`12h/24h` 通过；15m/5m 未过）。本版只改运行命名、回退与提示、文档，不改变这些模型结果，也不重新训练。详见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) 第 6 节。

## 已知限制

- Windows 安装包未做代码签名，首次运行可能触发 SmartScreen；更新器在未配置发布者证书时依赖 `latest.yml` 的 SHA-512 校验下载。安装/更新需要访问 GitHub，网络不通时按 [RELEASING.md](RELEASING.md) 第 4 节设 `D01_UPDATE_PROXY`（默认会探测本机 7890）。
- 桌面包不内嵌 Python 与 torch；跑统一模型/旧模型需要本机可用的 Python 环境（`YUANSHI_PYTHON` 可指定），只跑 `engine=rules` 不需要模型推理。GPU 只在本次验证过的 NVIDIA + CUDA 环境上测过；其它显卡/驱动/CUDA 版本未验证，CPU 可用但更慢。
- 模型结果来自单次历史留出与少量纸面记录，不保证盈利；15m/5m 仍为 `rejected`，不是可交易周期。GPU/CPU 与规则回退都不改变这一点。
- macOS 没有 1.0.54 安装包，只有 DSH 插件/仓库脚本路径；1.0.54 仅 `win32-x64`。
- 暂不支持应用内降级，也不支持同版本号替换二进制；回滚请保留上一版安装包手动重装，或发更高版本号。
- 1.0.54 的界面文案、提示与回退细节以最终安装包和 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md) 为准；1.0.53 的截图（`docs/demo/05–07`、`08` 的旧界面）仍显示旧的 `unified` 引擎标签，作为更新前后对照保留；1.0.54 的界面见 `docs/demo/09–15`。

## 相关文档

- [发版手册](RELEASING.md)
- [运行环境与回退](RUNTIME-COMPATIBILITY.md)
- [Windows 桌面应用：安装版、应用内更新、自动服务与打包](WINDOWS-APP.md)
- [YUANSHI 统一模型](YUANSHI-UNIFIED.md) · [快速开始](YUANSHI-QUICKSTART.md) · [演示](YUANSHI-DEMO.md)
