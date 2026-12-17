# D-01 Cockpit Windows 桌面应用：安装版、应用内更新、自动服务与打包

Windows 交付分两条线，共用同一套 Electron 主进程/外壳/Host/runtime 与状态目录：

- **安装版（当前推荐，1.0.54）**：electron-builder NSIS per-user 安装包 + electron-updater 应用内更新
  （GitHub Releases `latest.yml`）。安装一次后，后续版本在标题栏右侧更新 pill 里下载并重启安装，不再重下 zip。
  1.0.54 起引擎命名改为 `yuanshi`（旧 `unified` 兼容别名），新增 `rules` / `autoFallback` / `fallbackEngine`、
  无 CUDA→CPU 提示与元始页「运行与回退」。见 **§11–§16**。
- **便携包（历史产物，1.0.51，保留不动）**：`electron-packager` 免安装目录 + zip，不支持应用内更新。
  见 §1–§10（该部分是 1.0.51 便携包的构建/验证记录；当前源码已是 1.0.54，不要用 1.0.54 源码重打便携包，见 §9）。

- 当前源码版本：**1.0.54**（`apps/desktop/package.json`）；内置 D-01 Host：**3.8.4**（根 `package.json`）
- Electron **38.8.6**（win32-x64）；electron-updater **6.8.11**；electron-builder **26.18.0**
- **当前交付（安装版 1.0.54，GitHub latest）**：
  - `apps/desktop/dist-installer/D-01-Cockpit-Setup-1.0.54.exe` — **115,406,677 字节**，SHA-256
    `BA730C949F4BE1FD5318A623E574FC7ADB203DA57B3F84475C6A2086A7DD9FDC`（最终重建版；初版 115,406,574 /
    `24F9D785…` 只用于 1.0.53→1.0.54 实测，见 §16.4）
  - `D-01-Cockpit-Setup-1.0.54.exe.blockmap`（121,327 字节，SHA-256 `374D144E…`）、`latest.yml`
    （356 字节，SHA-256 `FA0401D8…`；`sha512 wFafHLht…`，`releaseDate 2026-12-17T18:16:01.489Z`）
  - Release：`v1.0.54` — https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.54
    （`published_at=2026-12-17T18:12:12Z`；`updated_at=2026-12-17T18:16:40Z` 资产替换为最终重建版；latest；
    非 draft/prerelease；除 3 个安装资产外还附
    `RELEASING.md`、`RUNTIME-COMPATIBILITY.md`、`RELEASE-NOTES-v1.0.54.md`）
  - 更新日志：`<stateRoot>\state\yuanxi\run\app-update.log`
- **上一版安装包（1.0.53，保留，不再 latest）**：`D-01-Cockpit-Setup-1.0.53.exe`（115,399,654 字节，SHA-256
  `9DB12CBC…`）+ blockmap + `latest.yml` 历史见 §12.5；GitHub Release `v1.0.53` 仍可下载；1.0.52 基线
  （115,399,490 字节）只在本地。1.0.53 构建/实测历史保留在 §12.5、§13。
- **便携包（1.0.51，保留）**：`apps/desktop/dist/D-01 Cockpit-win32-x64/` + `D-01 Cockpit-1.0.51-win32-x64.zip`；
  无更新组件（不显示更新 pill），§5–§7 为它当时的构建/验证记录。
- 设计背景与 macOS 侧细节见 [`docs/DESKTOP-APP.md`](DESKTOP-APP.md)；YUANSHI 模型契约见
  [`docs/YUANSHI-INTEGRATION.md`](YUANSHI-INTEGRATION.md)、[`docs/YUANSHI-MULTI-TIMEFRAME.md`](YUANSHI-MULTI-TIMEFRAME.md)。

本次 desktop 侧改动只在 `apps/desktop/`、`docs/WINDOWS-APP.md` 与 `docs/demo/05..15` 截图；没有改业务模型、
`packages/`、根 `client.js`、`tests/`、`yuanxi_service/` 或 `docs/YUANSHI-*`。安装版/更新代码由 lead 与 desktop-dev 协作：
`electron/updater.cjs`、`main.cjs`、`preload.cjs`、`shell/{main.jsx,style.css}`、`package.json` 的 `build`/依赖、
`scripts/make-installer.mjs`；1.0.54 的引擎/回退/CPU 提示平台与 UI 由 collector-dev、ui-dev 与 lead 完成；
desktop-dev 负责 `yuanxi-service.cjs` 的 Python 回退、安装/更新/发布实测、1.0.53→1.0.54 更新验证与本文档。

## 1. 总体结构

```
D-01 Cockpit.exe  (Electron 38.8.6, resources/app)
  └─ electron/main.cjs
       ├─ server/server.mjs  →  http://127.0.0.1:<随机端口>       D-01 Host（随机端口 + 窗口 token）
       │      ├─ market-radar.apply(ctx)  # /market-radar/api/*
       │      └─ d01-quant.apply(ctx)     # /d01/api/*（含 /d01/api/yuanxi/*）
       ├─ BrowserWindow → shell/index.html + shell/dist/bundle.{js,css} + /d01-client.js
       │      └─ preload.cjs → window.d01Desktop.{platform,setTheme}
       └─ electron/yuanxi-service.cjs  (supervisor)
              ├─ GET http://127.0.0.1:8787/health （<1s 超时）
              ├─ 复用已有健康服务：不拥有、不结束
              └─ 否则 spawn：
                   <python> -m yuanxi_service serve --host 127.0.0.1 --port 8787
                     --home <D01_STATE_DIR>\state\yuanxi\service
                     --artifacts <resources>\app\runtime\yuanxi\artifacts\perps
                     --no-auto-train --no-auto-promote
                   cwd = resources\app\runtime\yuanxi
                   日志 → <D01_STATE_DIR>\state\yuanxi\run\app-service.log
```

- **两个本地回环服务**：桌面 Host 仍是随机端口，只接受带 `x-d01-window` token 的同源请求
  （`server/access.mjs` 未改）；YUANSHI 服务固定 `127.0.0.1:8787`，因为 D-01 配置项
  `yuanxi.baseUrl` 默认就是 `http://127.0.0.1:8787`（`packages/d01-quant/quant/config.js`）。
- **自动启动只拉起服务**，不修改 D-01 配置：`yuanxi.enabled` 默认 `false`，`engine` 默认 `ys`。
  「元始」视图提供启用/停用、primary/advisory、刷新、训练、晋升/回退，但没有直接选择
  `engine`/`timeframe` 的控件；用 `scripts/yuanshi-unified-train.ps1`（或
  `POST /d01/api/yuanxi/config`）设置 `engine=unified`、`timeframe`，或直接使用已配置好的
  演示状态（`demo-state`）。
- 前端没有为 Windows 分叉：仍是根 `client.js`（由 `scripts/bundle-client.mjs` 从
  `packages/cockpit/client.js` 生成）与 `runtime/packages/d01-quant`。

## 2. Windows 适配

### 2.1 窗口与标题栏

`electron/main.cjs` 按平台构造 `BrowserWindow`：

| 平台 | 窗口配置 |
| --- | --- |
| macOS (`darwin`) | 保留原行为：`titleBarStyle: 'hiddenInset'`、`trafficLightPosition: {x:18,y:16}`、`vibrancy: 'under-window'`、`visualEffectState: 'active'` |
| Windows (`win32`) | `titleBarStyle: 'hidden'` + `titleBarOverlay: { color:'#f2f4f7', symbolColor:'#1f2937', height:44 }`、`icon: build/icon.ico`；不传 `vibrancy`/`trafficLightPosition` |
| 其他 | 默认窗口框，不做特殊标题栏 |

- 标题栏高度 44；Windows 的原生最小化/最大化/关闭按钮由 Electron 的 Window Controls Overlay
  画在右上角（约 138px 宽）。
- `shell/main.jsx` 启动时读取 `window.d01Desktop.platform`（由 `preload.cjs` 经 `contextBridge` 暴露），
  给 `<html>` 加 `platform-win` 类；`shell/style.css` 只在 `.platform-win` 下把标题栏
  `padding` 从 macOS 的 `0 16px 0 86px` 改为 `0 148px 0 16px`，并把背景设为实色
  `#f2f4f7`（日间）/`#0f1114`（夜间）以与原生 overlay 颜色一致。`-webkit-app-region: drag` 保留，
  `.titlebar-right` 仍是 `no-drag`。
- 主题切换同步原生按钮配色：`main.jsx` 的 theme effect 调 `window.d01Desktop.setTheme(theme)`
  → IPC `d01:theme` → `win.setTitleBarOverlay({color,symbolColor,height:44})`（仅 win32）。
- 保留的既有安全/交互行为：窗口标题 `D-01 Cockpit`、外链只允许 `http(s)` 且经 `shell.openExternal`、
  `will-navigate` 同源限制、`CommandOrControl+Shift+D` 切换主题、`contextIsolation: true` /
  `nodeIntegration: false` / `sandbox: false`、请求头注入 `x-d01-window`。
- 关闭行为：`window-all-closed` → 关 Host、停自有 YUANSHI 子进程；非 macOS 随后 `app.quit()`。
  macOS 关窗不退出、`activate` 时重新 `boot()` 的逻辑保留。
- 修复了一个退出竞态：原先 `app.quit()` 在窗口仍打开时（macOS ⌘Q、`D01_SMOKE_EXIT=1`）会先走
  `before-quit` → `server.close()`，而渲染进程的 keep-alive 连接会让 `server.close()` 永不回调。
  现在 `server/server.mjs` 的 `close()` 在 `server.close()` 后调用 `closeAllConnections()`（并带
  1.5s 兜底），窗口关闭与程序化退出都能在约 1s 内完成（见第 7 节实测）。

### 2.2 图标

- `build/icon.ico` 由 `scripts/make-win-icon.py` 从现有 `build/icon.icns` 生成：ICNS 内最大的 PNG
  （1024×1024）经 Pillow 重采样为 7 个尺寸（256/128/64/48/32/24/16），共 46,927 字节。
  脚本只在重新生成图标时需要 Pillow；`icon.ico` 已生成，日常重建不需要 Python/Pillow。
- `electron-packager` 用 `rcedit` 把图标和 `win32metadata` 写进 exe；实测 exe 属性：
  `ProductName=D-01 Cockpit`、`FileDescription=D-01 Cockpit - Quant Cockpit`、`CompanyName=D-01`、
  `FileVersion/ProductVersion=1.0.51`、`OriginalFilename=D-01 Cockpit.exe`、`LegalCopyright=Copyright (c) 2026 D-01`。
- `build/icon.svg` 仍随包（Host 的 `/icon.svg` 路由会读它）。

### 2.3 `ELECTRON_RUN_AS_NODE` 与启动器

DSH 终端会继承 `ELECTRON_RUN_AS_NODE=1`；此时直接运行 `D-01 Cockpit.exe` 会被 Electron 当成
Node 进程，不创建窗口。这个变量在 Electron 加载 JS 之前就被读取，应用内部无法补救。因此：

- 资源管理器双击 exe 不受影响（普通桌面环境没有该变量）。
- 从已打开 DSH / 开发终端启动时，用包内 `D-01 Cockpit.cmd`：
  ```bat
  set "ELECTRON_RUN_AS_NODE="
  start "" "%~dp0D-01 Cockpit.exe" %*
  ```
  或在 PowerShell 里先 `Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue`。
- `--no-sandbox` 不是日常必需：本次实测不加该参数，打包 exe 也能正常开窗并自动拉起服务。
  只有系统策略/受限环境导致 Electron 沙箱无法启动时才加。

## 3. `runtime/yuanxi`：模型服务运行时副本

`build.mjs` 把模型服务及其 Python 依赖复制到 `apps/desktop/runtime/yuanxi/`（打包后位于
`resources/app/runtime/yuanxi`），使应用包离开仓库也能启动服务。不复制 `.venv`/torch/`local_runs`。

| 复制项 | 大小（本次） | 作用 / 原因 |
| --- | --- | --- |
| `yuanxi_service/` | 0.39 MB / 17 文件 | HTTP 服务本体：`cli.py`、`service.py`、`httpserver.py`、`inference.py`、`unified.py`、`mtf.py`、`registry.py`、`ledger.py`、`training.py` 等；排除 `tests/` 与 `__pycache__` |
| `perps/` | 0.08 MB / 16 文件 | `yuanxi_service` 导入 `perps.features`、`perps.feed`、`perps.ledger`、`perps.train` |
| `quant/` | 0.06 MB / 13 文件 | `quant.models.MarketNet`；`quant.models` 又导入 `quant.data` |
| `core/` | 3 文件 | **必需但容易漏**：`quant/models.py` 顶部 `from core.control import crossed_terms, utility, accepted, conflict_gates`；只复制 `quant` 不复制 `core` 会在启动时 `ModuleNotFoundError: core` |
| `artifacts/perps/` | 14.72 MB / 11 文件 | `model-41.pt`、`model-42.pt`、`model-43.pt`（各 3.70 MB）与 `report.json`、审计 CSV/HTML 等；服务首次启动从此处 bootstrap |
| `requirements-gpu.txt`、`requirements-service.txt` | 小 | 参考：GPU 版依赖为 `torch==2.6.0+cu124`、`numpy==2.3.5` |

合计 **15.24 MB / 62 文件**；加 Host runtime 后 `runtime/` 共 18.2 MB / 188 文件。`build.mjs` 会打印
体积。若 `yuanxi_service` 后续新增对 `Project-YUANSHI` 其它目录的顶层 import，需要同步在
`build.mjs` 的 `yuanxiSources` 里增加复制项（当前 `unified.py`/`mtf.py` 只依赖上述目录）。

## 4. 自动启动与复用 YUANSHI 服务

实现：`electron/yuanxi-service.cjs`（`createYuanxiSupervisor`）。在窗口 `loadURL` 完成、显示之后由
`setImmediate` 触发，不阻塞开窗；启动失败只写日志，不弹错误框、不影响量化/行情/纸面账本。

### 4.1 流程

1. 若 `YUANSHI_AUTOSTART=0`（也接受 `false/off/no`）：记日志并跳过，状态 `disabled`。
2. `GET http://127.0.0.1:<port>/health`，超时 900 ms。返回 200 且 `ok:true` 且带 YUANSHI 特征
   （`service` 含 `yuanshi`，或含 `active_version`/`device`/`mtf_active`/`unified` 字段）→ **复用**：
   状态 `reused`、`owned=false`；退出时绝不动它（它可能来自开发终端、`yuanshi-control` 或另一个应用实例）。
3. 找不到现成服务 → 解析运行时代码目录（优先 `YUANXI_SERVICE_DIR`，其次
   `<app>/runtime/yuanxi`，再向上找同级 `Project-YUANSHI`，最后是本仓库旁的 `Project-YUANSHI`）。
4. 解析 Python 并验证（见 4.3）。
5. 在 `cwd=runtime/yuanxi` 下 spawn 服务；`--home` 固定为 `<stateRoot>/state/yuanxi/service`，
   `--artifacts` 指向随包的 `artifacts/perps`；固定 `--no-auto-train --no-auto-promote`
   （自动 YS 挑战者训练关闭；MTF / Unified 训练由界面按钮、脚本或 API 手动触发）。
6. 每 400 ms 轮询 `/health`，默认最多等 90s（`YUANSHI_START_TIMEOUT_MS` 可调）。健康后写
   `healthy ... after N ms (device=..., active=..., version=...)`。
7. 子进程退出/超时/找不到 Python → 状态 `failed`/`unavailable`，日志附原因与日志尾部；应用继续运行，
   「元始」视图会按自身轮询显示“服务未连接”。**每个应用生命周期只尝试一次**（重启应用再试）。

实测时间线（打包 exe，CUDA）：01:11:25.49 开始找 Python → 01:11:26.94 选中解释器（约 1.45s，
`import torch, numpy` 校验）→ 01:11:28.58 健康（spawn 后 **1641 ms**）。最终演示状态（`demo-state`）实测：
01:16:25 启动 → 01:16:27.84 选中解释器 → 01:16:29.87 健康（spawn 后 **2032 ms**，`device=cuda`，
home=`demo-state\state\yuanxi\service`）；`.cmd` 启动器实测 spawn 后 1634 ms 健康。应用启动到健康合计约 3–4s。

### 4.2 归属与退出

- 只有本次 spawn 的进程才归应用所有（`owned=true`，记录 launcher PID）。
- Windows 的 venv `python.exe` 是启动器，会再派生真正的解释器子进程；因此退出时用
  `taskkill /pid <launcher> /T /F` 结束整棵进程树（普通 `child.kill()` 会留下 8787 上的孤儿）。
  POSIX 分支为 `SIGTERM` → 2.5s → `SIGKILL`。
- 退出路径：`window-all-closed`（关窗）、`before-quit`（⌘Q / `app.quit()`，先阻止默认退出、异步清理后再退出）、
  `will-quit` 与 `process.on('exit')` 的同步兜底。正常退出后 8787 释放，`python.exe` 无残留（实测）。
- **强制结束**（任务管理器结束进程、`Stop-Process -Force`、崩溃、断电）不会执行清理：自有服务会继续
  运行。下次启动会探测到它并“复用”（此时应用不拥有它，关闭应用不会再结束它）。需要清理时：
  `Get-NetTCPConnection -State Listen -LocalPort 8787` 找 PID → `taskkill /PID <pid> /T /F`。
- 复用外部服务时退出：外部服务继续 healthy，PID 不变（实测）。
- 多实例：第二个应用实例会复用第一个启动的服务（`reused`）；关闭第一个实例会停掉服务，第二个实例需
  重启应用或手动启动服务。当前未加单实例锁。

### 4.3 Python 解析

按顺序尝试，命中即停：

1. `YUANSHI_PYTHON`（显式路径，仍会验证 `import torch, numpy`）。
2. `VIRTUAL_ENV` 指向环境的 `Scripts\python.exe`。
3. 从应用根目录 / exe 所在目录逐级向上（最多 8 层）推导的 `.venv`：
   `<dir>\.venv\Scripts\python.exe`、`<dir>\Project-YUANSHI\.venv\Scripts\python.exe`、
   `<dir>\repos\Project-YUANSHI\.venv\Scripts\python.exe`、`<dir>\repos\d01-cockpit-quant\.venv\Scripts\python.exe`。
   本机 `C:\deepseek-harness\.venv\Scripts\python.exe` 就是从祖先目录 `C:\deepseek-harness` 推导命中的；
   exe 同级的 `runtime\python` / `python` 目录也会被尝试（为将来内嵌 Python 预留）。
4. **安装版本机回退**（安装到 `%LOCALAPPDATA%\Programs\...` 后不在仓库目录内，祖先推导找不到 venv）：
   `C:\deepseek-harness\.venv\Scripts\python.exe` 与 `%USERPROFILE%\deepseek-harness\.venv\Scripts\python.exe`
   （位于祖先推导之后、PATH 之前，仍做 `import torch, numpy` 校验）。本机已设用户级
   `YUANSHI_PYTHON=C:\deepseek-harness\.venv\Scripts\python.exe`（优先命中）；实测**干净环境**（仅用户级
   `YUANSHI_PYTHON`，无 `D01_STATE_DIR`、无 `--no-sandbox`）启动安装版可自动拉起 CUDA 服务。
5. PATH 上的 `py -3`、`python`。

验证方式：`spawnSync(candidate, [...args, '-c', 'import torch, numpy'], {timeout: 30000, windowsHide:true})`，
退出码 0 才算可用；存在但失败的候选会把原因写进日志（如 `not found`、`exit 1: No module named 'torch'`）。
全部失败 → `unavailable`，日志提示设置 `YUANSHI_PYTHON`。

GPU/设备：**默认不设置 `YUANSHI_DEVICE`**，服务自行选择 CUDA，不可用时回退 CPU。本次验证环境
（`C:\deepseek-harness\.venv`，torch 2.6.0+cu124）`/health` 返回：
`device:"cuda"`, `cuda_available:true`, `gpu_name:"NVIDIA GeForce RTX 4060 Ti"`, `torch_version:"2.6.0+cu124"`,
`unified_device:"cuda"`, `legacy_device:"cpu"`。CPU-only torch 时同一字段会是 `cpu`，服务仍可运行。
需要强制 CPU 时设 `YUANSHI_DEVICE=cpu`（沿用 `requirements-gpu.txt` 的 cu124 轮子或自备 torch 均可）。

### 4.4 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `D01_STATE_DIR` | `%USERPROFILE%\.dsh\d01-quant` | 状态根；`<root>\state` 是 D-01 状态库；服务 home=`<root>\state\yuanxi\service`，日志=`<root>\state\yuanxi\run\app-service.log`。原样传给子进程（也显式写入子进程 env） |
| `YUANSHI_AUTOSTART` | 开启 | `0`/`false`/`off`/`no` 关闭自动启动（含复用探测） |
| `YUANXI_PORT` | `8787` | 模型服务端口；改端口时需把「元始」视图里的服务地址（`yuanxi.baseUrl`）改成同一地址，自动启动不会改配置 |
| `YUANSHI_PYTHON` | 自动发现 | 指定 `python.exe`；验证失败会继续尝试后续候选 |
| `YUANXI_SERVICE_DIR` | 随包 `runtime/yuanxi` | 覆盖服务代码目录（调试/开发时指向仓库 `Project-YUANSHI`） |
| `YUANSHI_START_TIMEOUT_MS` | `90000` | spawn 后等待 `/health` 的上限 |
| `YUANSHI_DEVICE` | 不设置（服务自动） | 仅在外部显式设置时继承；用于强制 `cuda`/`cpu` |
| `ELECTRON_RUN_AS_NODE` | — | 从 DSH 终端启动时必须清掉，或用 `D-01 Cockpit.cmd` |

`YUANSHI_SERVICE_TOKEN` 等变量按原样继承给子进程；D-01 侧 token 用 `D01_YUANXI_TOKEN` 或配置项。
`--no-auto-train` 下 `/health` 的 `auto_train:false`；`unified`/`mtf` 训练不自动触发。

### 4.5 日志示例（本次实测，节选）

`C:\deepseek-harness\desktop-demo-state\state\yuanxi\run\app-service.log`：

```
[2026-12-17T17:11:25.486Z] [d01-desktop] looking for Python (torch + numpy) for YUANSHI; serviceDir=...\resources\app\runtime\yuanxi; stateRoot=C:\deepseek-harness\desktop-demo-state
[2026-12-17T17:11:26.935Z] [d01-desktop] using Python: C:\deepseek-harness\.venv\Scripts\python.exe
===== 2026-12-17T17:11:26.935Z D-01 desktop starting YUANSHI service =====
[2026-12-17T17:11:26.940Z] [d01-desktop] spawned pid=19568: ... -m yuanxi_service serve --host 127.0.0.1 --port 8787 --home ...\desktop-demo-state\state\yuanxi\service --artifacts ...\resources\app\runtime\yuanxi\artifacts\perps --no-auto-train --no-auto-promote
[yuanshi] yuanshi-service 0.2.0 listening on http://127.0.0.1:8787 (home=..., active=ys-perps-0.2.0, auto_train=False, auto_promote=False, check_interval_s=60.0, token=off)
[2026-12-17T17:11:28.577Z] [d01-desktop] YUANSHI service healthy at http://127.0.0.1:8787 after 1641 ms (device=cuda, active=ys-perps-0.2.0, version=0.2.0)
[yuanshi] 2026-12-17T17:11:42.044Z GET /v1/models -> 200 0.2ms
...
[2026-12-17T17:11:47.545Z] [d01-desktop] stopping owned YUANSHI service pid=19568
```

复用外部服务时只写一行：`reusing existing YUANSHI service at http://127.0.0.1:8787 (pid unknown; not owned) device=cuda ...`。
日志为追加写，每次启动有 `===== ... starting =====` 分隔；桌面侧行以 `[d01-desktop]` 开头，服务侧原样输出。

## 5. 打包

> 本节及 §6–§7 记录的是 **1.0.51 便携包**（electron-packager）的构建与验证；**1.0.53 安装版**
> （electron-builder NSIS + 应用内更新）见 §12。安装版工作中便携 `dist/` 保持未动。

### 5.1 前置

- 仓库：`C:\deepseek-harness\repos\d01-cockpit-quant`，同级 `C:\deepseek-harness\repos\Project-YUANSHI`（`build.mjs` 从它复制 `runtime/yuanxi`）。
- `apps/desktop/node_modules` 已装好（electron 38.8.6、electron-packager 17.1.2、esbuild、react）。
  本机 `node` 不在 PATH，用绝对路径：
  `C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`。
- Electron win32-x64 zip：`electron-packager` 需要 `electron-v38.8.6-win32-x64.zip`。`make-win.mjs` 会：
  1) 先找 `apps/desktop/electron-zip/`；2) 再找 `%LOCALAPPDATA%\electron\Cache\*\`；
  3) 找到就复制到 `electron-zip/` 并用 `electronZipDir` 离线打包（本次即如此：缓存里已有 136,432,758 字节的 zip）；
  4) 都没有才让 `@electron/get` 下载（脚本会设 `ELECTRON_GET_USE_PROXY=true`；需要时自行设
     `HTTPS_PROXY=http://127.0.0.1:7890`、`HTTP_PROXY`）。
- 重新生成图标（仅当要改图标）：`<Pillow 的 python> scripts/make-win-icon.py`。

### 5.2 一条命令（推荐）

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node 'C:\deepseek-harness\repos\d01-cockpit-quant\apps\desktop\scripts\make-win.mjs'
```

脚本按顺序做：

1. 用 `process.execPath` 跑 `build.mjs`（esbuild 打包 `shell/main.jsx` → `shell/dist/bundle.{js,css}`；
   复制 `packages/d01-quant`、`packages/market-radar`、根 `package.json`、根 `client.js`；复制
   `runtime/yuanxi`）。
2. `electron-packager` 打包 win32-x64（`asar:false`、`overwrite:true`、`icon: build/icon.ico`、
   `appVersion=1.0.51`、`win32metadata`；`electronVersion=38.8.6`）。
3. 复制 `README-WINDOWS.txt` 到应用目录与 `dist/`；写入 `D-01 Cockpit.cmd` 启动器。
4. 用 Windows 自带 `tar.exe -a -c -f` 把 `D-01 Cockpit-win32-x64/` 与根级 `README-WINDOWS.txt` 打成 zip
   （失败回退 `Compress-Archive`）；写 `dist/BUILD-INFO.json`。

本机热缓存下实测：**完整 build + package + zip ≈ 12.7–13.1s**（最终一次 12.8s；`--skip-build` 直接打包
≈ 12.9s，主要耗时在复制/压缩约 360 MB 的 Electron 目录）。首次若需下载 Electron zip，会额外增加下载时间。

可选参数：

```powershell
# 只重新打包（复用现有 shell/dist 与 runtime/；UI 有改动时不要用）
& $node scripts\make-win.mjs --skip-build
# 只出便携目录，不压 zip（快速迭代）
& $node scripts\make-win.mjs --skip-zip
```

`package.json` 新增 `build:win`（`node scripts/make-win.mjs --skip-zip`）与 `package:win`
（`node scripts/make-win.mjs`）；在 `node` 在 PATH 的机器上可 `pnpm run package:win`。macOS 的
`package`/`package:x64`/`package:universal`/`dmg` 脚本保持原样（本机未重跑 macOS 打包）。

### 5.3 打包器忽略项与「为什么不带 node_modules」

`ignore` 正则排除：`/dist`、`/electron-zip`、`/node_modules`、`/scripts`、旧图标中间产物
（`build/icon.iconset`、`build/icon.png`、`build/icon-1024.png`）、`README.md`、`WINDOWS-README.txt`
（打包后再复制进应用目录）、lock 文件、`.gitignore`。保留 `runtime/`、`shell/dist/`、`build/icon.ico`、
`build/icon.svg`、`server/`、`electron/`、`package.json`。

`node_modules` 整体不复制是安全的：桌面 Host（`server/server.mjs`）与 `runtime/packages/d01-quant`、
`market-radar` 的运行时 import 只使用 `node:*` 内置模块（含 `node:sqlite`，由 Electron 自带 Node 提供），
没有第三方 npm 依赖；打包后 `resources/app` 下无 `node_modules`，体积只剩 Electron + runtime。
如果今后 Host 引入 npm 依赖，需要把该依赖从 ignore 中放回或改回 `prune:true` 保留生产依赖。

### 5.4 产物与目录

```
apps/desktop/dist/
├─ D-01 Cockpit-win32-x64/              # 便携目录（最终 343.7 MB / 279 文件，360,437,886 字节）
│  ├─ D-01 Cockpit.exe                  # 210,159,616 字节，图标/版本信息已写入
│  ├─ D-01 Cockpit.cmd                  # 清 ELECTRON_RUN_AS_NODE 后启动 exe
│  ├─ README-WINDOWS.txt
│  ├─ locales/ *.pak *.dll *.bin ...    # Electron 38.8.6 运行时
│  └─ resources/app/
│     ├─ electron/{main.cjs,preload.cjs,yuanxi-service.cjs}
│     ├─ server/{server.mjs,access.mjs}
│     ├─ shell/{index.html,dist/bundle.js,dist/bundle.css}
│     ├─ build/{icon.ico,icon.svg}
│     ├─ runtime/{client.js,package.json,packages/...,yuanxi/...}
│     ├─ package.json
│     └─ build.mjs
├─ D-01 Cockpit-1.0.51-win32-x64.zip     # 144.0 MB（151,022,998 字节），含目录 + 根级 README-WINDOWS.txt
├─ README-WINDOWS.txt                    # zip 根级说明
└─ BUILD-INFO.json
```

zip 内条目形如 `D-01 Cockpit-win32-x64/...` 与 `README-WINDOWS.txt`（共 311 项）。`dist/`、`runtime/`、
`shell/dist/`、`electron-zip/`、`node_modules/` 已在 `apps/desktop/.gitignore` 中忽略；`build/icon.ico`、
`scripts/make-win.mjs`、`scripts/make-win-icon.py`、`WINDOWS-README.txt`、`electron/*.cjs`、`docs/WINDOWS-APP.md`
属于源码，应随提交进入仓库。本次环境没有可用的 `git` 命令，未执行提交/暂存。

### 5.5 最终重建（UI + 服务稳定后）

UI 在 `packages/cockpit/client.js`，根 `client.js` 是生成物；`make-win.mjs` 只复制根 `client.js`。
所以最终顺序必须是：

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$repo = 'C:\deepseek-harness\repos\d01-cockpit-quant'
# 1) UI 改完后先重建根 client.js（由 ui-dev / lead 执行）
& $node "$repo\scripts\bundle-client.mjs"
# 2) 重新构建 runtime 并打包（build.mjs 会复制最新 client.js、packages/、yuanxi_service/）
& $node "$repo\apps\desktop\scripts\make-win.mjs"
```

耗时约 13–15s（不含第 1 步，约 1–2s）。最终交付包经历了三次构建，以最后一次为准：

1. **01:16:16**：首次完整重建（`builtAt=2026-12-17T17:16:16.141Z`，13.1s）。
2. **01:17:48**：`yuanxi_service/httpserver.py` 又更新（新增 `_drain_unread_body()`，用于 early error 401/404
   前丢弃未读请求体；路由与契约未变，12,123 → 13,419 字节）；关闭应用后于 **01:18:48** 重新完整构建
   （`builtAt=2026-12-17T17:18:48.492Z`，12.8s），把该版打进包。
3. **01:19:56–58**：`packages/cockpit/client.js` 做了一处 UI 小改动（181,613 → 181,643 字节，根 `client.js`
   790,567 → 790,597 字节）；**lead 于 01:20:04–17 用同一命令重新构建**，即当前交付包：
   `BUILD-INFO.json.builtAt=2026-12-17T17:20:17.280Z`，folder 360,437,886 字节 / 279 文件，
   zip 151,022,998 字节 / 311 项。

**当前最终包**核对结果（源 = 包内 = zip 条目，逐一 SHA-256）：

- `runtime/client.js` = 根 `client.js`：`8C21198F668B478D…`（mtime 01:19:58）
- `yuanxi_service/httpserver.py`：`512FA4BD4F384025…`（mtime 01:17:48）
- `yuanxi_service/unified.py`：`BF8DFD5C8AA41AE3…`（mtime 01:15:11）；`cli.py` `AC47A70FBDD3615F…`
- 49 对文件全部一致：`yuanxi_service/*.py`、`perps/*.py`、`quant/*.py`、`core/*.py`、
  `artifacts/perps/model-{41,42,43}.pt` 与 `report.json`、`d01-quant/index.js`、`quant/yuanxi/provider.js`、
  `market-radar/index.js`
- 应用层同样一致：`electron/{main,preload,yuanxi-service}.cjs`、`server/{server,access}.mjs`、
  `shell/dist/bundle.{js,css}`、`build/icon.ico`、`package.json`；zip `testzip()` 无坏项，条目哈希与 dist 一致。
- 打包后运行时源码无变化（`test_unified.py` 等测试文件不进包）。若此后 UI 或服务端运行代码再改，旧的 dist 不会
  自动更新，按上面两条命令重跑并重新核对哈希。

## 6. 直接运行

> 下面是 1.0.51 便携包的直接运行方式（历史/备用）。**安装版（1.0.53）的安装与启动见 §11.1**。

1. 解压 `D-01 Cockpit-1.0.51-win32-x64.zip` 到任意**本地**目录（不要在 zip 预览里直接运行；路径可含空格/中文，已实测带空格的路径）。
2. 双击 `D-01 Cockpit.exe`（或 `D-01 Cockpit.cmd`）。首次启动会创建状态目录并引导 YUANSHI 模型（约 1–3s）。
3. 顶部默认进入「量化」；点「元始」查看服务状态、GPU/设备、预测、模型与训练入口。

从 DSH 终端启动（演示常用）：

```powershell
$exe = 'C:\deepseek-harness\repos\d01-cockpit-quant\apps\desktop\dist\D-01 Cockpit-win32-x64'
$env:D01_STATE_DIR = 'C:\deepseek-harness\desktop-demo-state'   # 可选：演示用独立状态目录
$env:YUANSHI_PYTHON = 'C:\deepseek-harness\.venv\Scripts\python.exe'  # 可选：不设也会自动发现
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
& "$exe\D-01 Cockpit.exe"
# 或者：& "$exe\D-01 Cockpit.cmd"   （.cmd 会清变量并启动，PowerShell 立即返回）
```

- 不设 `D01_STATE_DIR` 时使用 `%USERPROFILE%\.dsh\d01-quant`；设了就用它做根，Yuanxi home 为
  `<根>\state\yuanxi\service`。
- 想确认服务是否起来了：`Invoke-WebRequest http://127.0.0.1:8787/health -UseBasicParsing`。
- 演示/排查时可看日志：`<根>\state\yuanxi\run\app-service.log`。

### 6.1 数据目录

| 路径 | 内容 |
| --- | --- |
| `%USERPROFILE%\.dsh\d01-quant\`（或 `%D01_STATE_DIR%`） | 数据根；`D01_STATE_DIR` 为空时默认值 |
| `<根>\state\` | D-01 状态库：`config.json`（含 `yuanxi.baseUrl`/`enabled`/`engine`）、`paper.json`、`trading.json`、`session.json` 等；只读锁在这里 |
| `<根>\state\yuanxi\service\` | YUANSHI 服务 home：`registry.json`、`models/`（bootstrap 的 `ys-perps-0.2.0` 三份权重）、`jobs/`、`predictions.jsonl`、`samples.jsonl`、`mtf/` 等（由服务维护） |
| `<根>\state\yuanxi\run\app-service.log` | 应用自动启动日志 + 服务 stdout/stderr（追加写） |
| `%USERPROFILE%\.dsh\d01-market-radar\cache`（或 `D01_CACHE_DIR`） | 行情/雷达缓存（沿用原有逻辑，不受 `D01_STATE_DIR` 影响） |

### 6.2 只读锁

桌面应用与 DSH 内的 D-01 共用同一状态根；单写者锁由 `packages/d01-quant/index.js` 的既有实现负责（本次未改）。
DSH 内 D-01 正在运行/占用状态库时，桌面应用以只读启动，标题栏显示「只读 · 另一实例运行中」；先停用/退出
DSH 内的 D-01，再点标题栏「接管写入」。反过来 DSH 内再启动时同理。演示时若两个入口都要用，建议用独立
`D01_STATE_DIR` 区分，或只保留一个写入方。本次未构造双实例写锁场景做专项验证（沿用 macOS 版逻辑）。

## 7. 验证记录

环境：Windows，`C:\deepseek-harness\.venv`（torch 2.6.0+cu124，RTX 4060 Ti）；启动的是最终包
`apps/desktop/dist/D-01 Cockpit-win32-x64/D-01 Cockpit.exe`（01:16 构建）。#1–#7 使用独立测试状态
`D01_STATE_DIR=C:\deepseek-harness\desktop-demo-state`；#8–#9 使用演示状态 `C:\deepseek-harness\demo-state`
与 lead 预置的统一模型数据。`YUANSHI_PYTHON` 均显式指向 venv（不设时也会从祖先目录自动发现同一路径）。

| # | 场景 | 结果 |
| --- | --- | --- |
| 1 | `make-win.mjs` 完整 build+package+zip | 退出 0，12.8s（我在 01:18:48 的构建；01:20:17 最终包见 #11）；exe 版本信息正确；该次 folder 343.7 MB/279 文件，zip 144.0 MB/311 项；`builtAt=2026-12-17T17:18:48.492Z` |
| 2 | 首次启动（`--no-sandbox`）并自动启动服务 | 窗口 1560×980 正常渲染；8787 `/health` 就绪，`device=cuda`、RTX 4060 Ti、torch 2.6.0+cu124、`home=...\desktop-demo-state\state\yuanxi\service`；日志 `healthy ... after 1641 ms`；元始视图已发 `/v1/models`、`/v1/training/jobs`、`/v1/dataset/stats`；`D01_SMOKE_EXIT=1` 后 exit 0；8787 释放、无自有 python 残留 |
| 3 | 不加 `--no-sandbox` 直接启动 exe | 正常开窗、自动服务 healthy（`smoke\plain-window.png`） |
| 4 | 退出竞态修复后自有服务退出 | `D-01_SMOKE_EXIT=1` 在截图后立即退出（总 9.7s）；日志 `stopping owned YUANSHI service pid=...`；8787 无监听、`yuanxi_service.*8787` 进程 0 |
| 5 | 复用外部已有服务 | 先用打包 runtime 手动在 8787 起一个外部 YUANSHI（home=`external-home`）；应用日志 `reusing existing ... not owned`，退出后外部 `/health` 仍 200、外部 python PID 41048/11640 不变；之后手动结束外部服务，8787 释放 |
| 6 | `YUANSHI_AUTOSTART=0` | 日志 `YUANSHI_AUTOSTART=0，跳过自动启动`；8787 不监听；窗口正常、退出 0 |
| 7 | 关闭窗口（`taskkill /PID`＝WM_CLOSE） | 应用与自有服务一并退出，8787 释放 |
| 8 | **demo 状态 + 元始视图**（`D01_SMOKE_CLICK_TEXT=元始`，26s 截图；01:16 构建，UI 与 unified 数据与最终包一致） | 启动 01:16:25 → 01:16:29.87 `/health` 健康（spawn 后 2032 ms，`device=cuda`，`home=demo-state\state\yuanxi\service`）；元始视图显示「已启用 / 服务健康 / active 版本 ys-unified-20261217-171257 / 模式 主决策」；「统一模型效果」显示 `GPU · CUDA`、架构 `538->384->192->3`、训练 28.4s、峰值显存 252 MB、验证样本 9760、验证门 通过 3·未过 5、整体方向准确率 49.4%、val_net_mean +0.42 bp、8 个周期表（4h/8h/12h 通过，3m/5m/15m/1h/24h 未过）以及 4h 验证曲线/训练损失/波动分桶；当前预测 4 条（SOL 做多 +0.0908、BNB 做空 -0.0659、BTC/ETH 空仓）均标 `ys-unified-…` 有效；服务日志有 `/v1/unified/models -> 200`；27.6s 后 exit 0，8787 释放、无 python 残留 |
| 9 | **`D-01 Cockpit.cmd` 启动器**（父环境故意设 `ELECTRON_RUN_AS_NODE=1`） | `cmd /c` 0.0s 返回并拉起 exe（主进程 36116）；正常开窗、`/health` 为 cuda/RTX 4060 Ti；11s 截图后退出 0；8787 释放、进程 0。证明 `.cmd` 清除 DSH 终端环境变量的路径有效 |
| 10 | **含 01:17:48 `httpserver.py` 的最终包冒烟**（测试状态 `desktop-demo-state`，未占用 demo 状态） | 01:18:58 启动 → `/health` 为 `device=cuda`、RTX 4060 Ti、home=`desktop-demo-state\state\yuanxi\service`，spawn 后 1636 ms 健康；`rebuilt-window.png`（1560×980）截图后 9.7s exit 0；8787 释放、无自有 python 残留。49 对文件哈希与 zip 条目核对见 5.5 |
| 11 | **最终交付包**（lead 于 01:20:17 重建，含 01:19:58 UI 微调） | `BUILD-INFO.json.builtAt=2026-12-17T17:20:17.280Z`；folder 360,437,886 字节 / 279 文件，zip 151,022,998 字节 / 311 项（`testzip()` 无坏项）；49 对运行时文件 + `electron/*`、`server/*`、`shell/dist/*`、`build/icon.ico`、`package.json` 与当前源一致；`client.js` `8C21198F668B478D…`、`httpserver.py` `512FA4BD4F384025…`、`unified.py` `BF8DFD5C8AA41AE3…`；01:20:19 应用启动（PID 38084），8787 服务 `device=cuda`、`home=demo-state\state\yuanxi\service`、`unified_active=3`（由 lead 运行/演示，未改动） |

证据（不属于仓库，保留供查看）：

- 窗口截图（`webContents.capturePage()`，只含网页内容；Windows 原生最小化/最大化/关闭按钮在真实窗口右上角，不在 PNG 中）：
  - **最终包 + 元始/统一模型**：`C:\deepseek-harness\desktop-demo-state\smoke\final-yuanxi.png`（顶部：服务状态 + 统一模型效果 + 按周期表）、`final-yuanxi-scrolled.png`（4h 曲线/训练损失/波动分桶）、`final-yuanxi.png.txt`（完整 innerText，含预测与模型版本）
    （`final-yuanxi*` 取自 01:16 构建；`rebuilt-window.png` 取自 01:18 构建；最终 01:20:17 包为 UI 微调后的重建，lead 的 CDP 验证/录屏见 `C:\deepseek-harness\demo\`）
  - `.cmd` 启动器：`C:\deepseek-harness\desktop-demo-state\smoke\cmd-launch.png` 及 `.log`/`.txt`
  - 其余：`window.png`（首次启动，量化视图）、`plain-window.png`（无 `--no-sandbox`）、`owned-window.png`、`reuse-window.png`、`noautostart-window.png`、`rebuilt-window.png` 及各自 `.png.log`
- 自动服务日志：`C:\deepseek-harness\desktop-demo-state\state\yuanxi\run\app-service.log`（测试状态）与
  `C:\deepseek-harness\demo-state\state\yuanxi\run\app-service.log`（最终 demo 状态，01:16、01:17 两次启动）
- 构建信息：`apps/desktop/dist/BUILD-INFO.json`；包内哈希核对见 5.5。

自动化截图钩子（仅当 `D01_SMOKE_CAPTURE` 设置时生效，正常启动无影响）：`D01_SMOKE_CAPTURE=<png>`、
`D01_SMOKE_DELAY_MS`（默认 12000）、`D01_SMOKE_CLICK_TEXT=<文本>`（如 `元始`；默认加载后 4s 点击，可用
`D01_SMOKE_CLICK_DELAY_MS` 调整）、`D01_SMOKE_SCROLL_TEXT=<文本>`（首张截图后滚动并输出 `*-scrolled.png`）、
`D01_SMOKE_EXIT=1`（截完后优雅退出）。每次截图同时写 `<png>.log` 与 `<png>.txt`（窗口 innerText）。#8 的
点击就是通过它点中顶部「元始」导航（`{"ok":true,"tag":"SPAN","matches":1}`），滚动定位到「◆ 统一模型效果」。

未在本次验证的范围：元始视图里的写操作按钮（启用/停用、切为仅观察、立即刷新、启动训练、晋升/拒绝/回退）
本次没有逐一点击（UI 由 ui-dev/lead 验证、接口由 service-dev 验证）；统一模型训练效果由 lead 在 8797 上验证，
本包只验证了 demo 状态数据的展示与 GPU/服务链路；真实 SmartScreen/杀软提示（本机未触发，无法替用户点“仍要运行”）；
双实例写锁竞争；真实屏幕上的原生 overlay 按钮外观（截图不含）；macOS 回归打包（本机为 Windows）。

清理：最终验证后无 `D-01 Cockpit.exe` 与 `yuanxi_service.*8787` 进程，8787 空闲。`demo-state` 被最终验证正常使用过
（`state\yuanxi\run\app-service.log` 追加了 01:16、01:17 两次启动记录；服务已停、窗口已关，状态可直接用于演示）。
测试状态 `C:\deepseek-harness\desktop-demo-state` 保留作证据（可整体删除）。验证时另有其它 agent/实验的 python
进程占用 8765（YS-001-Lab）；不属本应用，未触碰。

## 8. 故障排查

| 现象 | 排查 / 处理 |
| --- | --- |
| 双击/终端启动后没有窗口，进程一闪而过或列表里只有 node 风格进程 | 从 DSH 终端启动时 `ELECTRON_RUN_AS_NODE=1` 被继承。改用 `D-01 Cockpit.cmd`，或 `Remove-Item Env:ELECTRON_RUN_AS_NODE` 后重试。仍不行时用 `"D-01 Cockpit.exe" --no-sandbox` 验证是否沙箱/策略问题 |
| 元始显示“服务未连接” | 看 `<根>\state\yuanxi\run\app-service.log`：是否有 `using Python`、`spawned pid`、`healthy ... device=...`；若 `failed` 看原因与日志尾部。服务刚起来时 UI 可能要等下一轮 15s 轮询；可点「立即刷新」或重开元始视图。确认 `http://127.0.0.1:8787/health` 可达 |
| 日志写 `未找到可用的 Python` | 该 Python 无法 `import torch, numpy`。设置 `YUANSHI_PYTHON` 指向 venv 的 `Scripts\python.exe`；用 `python -c "import torch, numpy"` 自检；参考 `requirements-gpu.txt` 安装 CUDA 版 torch（`--extra-index-url https://download.pytorch.org/whl/cu124`） |
| 日志写 `服务进程在就绪前退出` / `启动后退出` | 查看日志里 Python traceback（常见：`ModuleNotFoundError`——`runtime/yuanxi` 少了某个依赖目录，需改 `build.mjs` 后重建；或 `cli.py` 语法错误——源码在编辑中，等服务端修好后重建）。`ModuleNotFoundError: core` 说明漏了 `core/` |
| `/health` 的 `device` 是 `cpu`（或 `cuda_available:false`） | 当前 Python 装的是 CPU 版 torch，或驱动/显存不可用。`python -c "import torch; print(torch.__version__, torch.cuda.is_available())"`；装 cu124 轮子；`unified_device`/`legacy_device` 字段可看统一模型与旧模型各自设备；需要时 `set YUANSHI_DEVICE=cpu` 强制 CPU（仍可运行，只是慢） |
| 8787 被占用 | `Get-NetTCPConnection -State Listen -LocalPort 8787` 看 `OwningProcess`；若是另一个 YUANSHI 会被自动复用；若是别的程序，关掉它，或 `set YUANXI_PORT=8788` 并在元始视图把服务地址改成 `http://127.0.0.1:8788`（自动启动不改配置） |
| 应用退出后仍有 `python.exe` 占着 8787 | 正常关窗/退出会 `taskkill /T /F` 整棵树；只有强制结束/崩溃会遗留。下次启动会复用该服务（不再拥有），要清理就 `taskkill /PID <8787 的 PID> /T /F` |
| 只读，无法启动量化/写状态 | 同一状态库被 DSH 内的 D-01 占用。先停 DSH 量化/退出 DSH 的 D-01，再点「接管写入」；或用独立 `D01_STATE_DIR` |
| SmartScreen「Windows 已保护你的电脑」/杀软误报 | 包未做代码签名（便携 zip 常见）。点「更多信息 → 仍要运行」，或按组织要求加白名单/自行签名。不要从未知来源重新下载本包 |
| 打包报 `缺少 build/icon.ico` | 运行 `python scripts/make-win-icon.py`（需要 Pillow），或从仓库恢复 `build/icon.ico` |
| 打包报 `runtime/yuanxi 不存在或不完整` | 需要同级 `Project-YUANSHI` 仓库；不要加 `--skip-build` 直接打包 |
| 打包卡在下载 Electron | 有缓存时不会下载：检查 `apps/desktop/electron-zip/electron-v38.8.6-win32-x64.zip` 或 `%LOCALAPPDATA%\electron\Cache\`；需要下载时设 `ELECTRON_GET_USE_PROXY=true`、`HTTPS_PROXY=http://127.0.0.1:7890`（`HTTP_PROXY` 同） |
| 改了 UI 但窗口没变 | `make-win.mjs` 只复制根 `client.js`；先在仓库根执行 `node scripts/bundle-client.mjs` 重新生成，再跑 `make-win.mjs`（不要加 `--skip-build`），并核对 `dist/BUILD-INFO.json` 的 `builtAt` 与 `runtime/client.js` mtime |

## 9. 已知限制

- **未签名**：安装版与便携包都未做代码签名，SmartScreen 可能提示；安装版没有 `publisherName`，electron-updater 的
  发布者签名校验被跳过（`verifySignature` 在无 `publisherName` 时返回 `null`），只依赖 `latest.yml` 的 SHA-512。
- **安装版（1.0.53）与便携包（1.0.51）并存**：安装版是当前推荐交付（§11–§14）；便携包保留为历史产物，不支持应用内更新
  （没有 `app-update.yml`，`unsupported`，不显示更新 pill）。
- **1.0.51 便携包保留、不要用 1.0.53 源码重打**：1.0.53 的 `main.cjs` 顶层 `require('./updater.cjs')`，后者顶层
  `require('electron-updater')`；`make-win.mjs` 忽略 `node_modules`，因此用 1.0.53 源码跑 `make-win.mjs` 得到的便携包
  会因缺少 `electron-updater` 启动失败。现有 `dist/` 是 01:20:17 用 1.0.51 源码打的，不含更新代码、可照常运行，
  但**不要重建**；便携版若需恢复，需把 `electron-updater` 打进包或改成惰性 require（本次未做，推荐安装版）。
- **不内嵌 Python/torch**：目标机器需要可用的 Python + torch + numpy（CUDA 版才有 GPU）。本机通过 venv 自动发现或
  `YUANSHI_PYTHON` 使用；换机部署需先照 `requirements-gpu.txt` 准备环境。这是当前包体积可控的前提。
- **`runtime/yuanxi` 是构建时快照**：`yuanxi_service`/`perps`/`quant`/`core`/`artifacts/perps` 改动后必须重建；
  1.0.51 便携包为 01:20:17 重建版；安装版 1.0.53 由 `make-installer.mjs` 之前的 `build.mjs` 重新复制
  （含 UI `client.js` `8C21198F668B478D…` 01:19:58、`httpserver.py` `512FA4BD4F384025…` 01:17:48、
  `unified.py` `BF8DFD5C8AA41AE3…` 01:15:11）。若此后服务端或 UI 运行代码再变，必须重跑 `build.mjs` + 重新打包/发版；
  旧的安装包/Release 不会自动更新。
- **自动启动只尝试一次、无进程守护**：服务在应用运行中途崩溃不会自动重启；重新打开应用或手动在终端启动即可。
  强制结束应用会遗留服务（下次复用）；复用外部服务时，关闭应用不会停它。
- **端口固定 8787 与 D-01 默认 baseUrl 绑定**；改 `YUANXI_PORT` 不会自动改 D-01 配置。
- **多实例无单实例锁**：见 4.2；演示时建议只开一个应用窗口。
- 标题栏原生按钮由 Windows overlay 绘制，`capturePage` 截图不含它们；本次通过窗口尺寸/内容区域（1560×980 全窗口）
  与打包参数确认 `titleBarStyle:'hidden'` 生效，最终外观请在真实窗口确认。
- 只读锁沿用 DSH Host 的既有实现；本次未再做双实例写锁专项验证。
- 本次未跑 macOS 打包回归（当前为 Windows 环境）；macOS 代码分支与默认行为保留。

## 10. 相关文件

- `apps/desktop/electron/main.cjs`：跨平台窗口、overlay、IPC、自动启动挂接、退出清理、`D01_SMOKE_CAPTURE` 测试钩子
- `apps/desktop/electron/yuanxi-service.cjs`：服务探测/复用、Python 发现与校验、spawn、健康轮询、日志、进程树清理
- `apps/desktop/electron/updater.cjs`：应用内更新状态机、electron-updater GitHub provider、代理探测、`clearCache`、IPC、`app-update.log`
- `apps/desktop/electron/preload.cjs`：最小 contextBridge（平台、主题、`update.{getState,check,download,install,onState}`）
- `apps/desktop/shell/main.jsx`、`shell/style.css`：`platform-win`、标题栏适配、`UpdatePill`（标题栏右侧）
- `apps/desktop/build.mjs`：shell 构建 + `runtime/` 与 `runtime/yuanxi/` 复制
- `apps/desktop/server/server.mjs`：退出时关闭 keep-alive 连接
- `apps/desktop/scripts/make-win.mjs`：Windows 打包 + zip + `BUILD-INFO.json`
- `apps/desktop/scripts/make-installer.mjs`：NSIS 安装包 + `latest.yml` + blockmap（electron-builder，`--publish never`）
- `apps/desktop/scripts/make-win-icon.py`、`build/icon.ico`：Windows 图标
- `apps/desktop/WINDOWS-README.txt`：随 zip 的中文启动说明
- `apps/desktop/package.json`：`build:win` / `package:win` / `installer:win`；`build`（`appId`/`productName`/`asar:false`/`nsis`/`publish` GitHub）；依赖 `electron-updater`、`electron-builder`
- `apps/desktop/dist-installer/`：`D-01-Cockpit-Setup-1.0.52.exe`、`D-01-Cockpit-Setup-1.0.53.exe`、`*.blockmap`、`latest.yml`（发布资产；另有 `win-unpacked/` 等中间产物，勿上传）
- `docs/demo/05-update-available.png`、`06-update-downloading.png`、`07-updated-1.0.53.png`：1.0.52→1.0.53 更新实拍
- `docs/demo/08-update-1.0.54-available.png`、`09-updated-1.0.54.png`、`10-updated-1.0.54-telemetry.png`：1.0.53→1.0.54 更新与元始/运行回退实拍；`11-cpu-no-cuda.png`、`12-rules-engine.png`、`13-fallback-rules.png`、`14-cpu-forced.png`、`15-gpu-yuanshi-final.png`：最终 1.0.54 的 CPU/规则/回退/GPU 实拍

## 11. 安装版与应用内更新（1.0.53 起；1.0.54 沿用；示例以 1.0.53 为主）

### 11.1 安装、目录与默认行为

> 本节/§12/§13 是 1.0.53 引入安装版与更新通道时的通用说明与实测；1.0.54 的当前安装包/hash、更新时间线、CPU/规则/回退实拍见 §16。

- 安装包：`apps/desktop/dist-installer/D-01-Cockpit-Setup-1.0.53.exe`（115,399,654 字节，SHA-256
  `9DB12CBCEFB36CD38B730B51ABBF6A4938A35F9ACC983122A6A96C03D0816E6D`）。双击按向导安装（oneClick、per-user、无需管理员）；
  静默安装：`Start-Process -FilePath <Setup.exe> -ArgumentList '/S' -Wait`（本机 1.0.52 实测 7.5s；52→53 的 NSIS 更新约 9s）。
- 安装位置：`%LOCALAPPDATA%\Programs\d01-cockpit-desktop\`（目录名来自 `package.json.name`，显示名 `D-01 Cockpit`）；
  内含 `D-01 Cockpit.exe`、`Uninstall D-01 Cockpit.exe`。
- 快捷方式：桌面 `%USERPROFILE%\Desktop\D-01 Cockpit.lnk`、开始菜单
  `%APPDATA%\Microsoft\Windows\Start Menu\Programs\D-01 Cockpit.lnk`
  （`createDesktopShortcut:true`、`createStartMenuShortcut:true`、`shortcutName:'D-01 Cockpit'`）。
  卸载：设置 → 应用 `D-01 Cockpit`，或 `Uninstall D-01 Cockpit.exe`（HKCU Uninstall 注册表项）。
- 安装目录（`asar:false`，全部是真实文件，Python 子进程可直接读 `runtime/yuanxi`）：

  ```
  %LOCALAPPDATA%\Programs\d01-cockpit-desktop\
    D-01 Cockpit.exe
    resources\app-update.yml            # owner/repo/provider/releaseType/updaterCacheDirName
    resources\app\
      electron\{main,preload,updater,yuanxi-service}.cjs
      server\...  shell\{index.html,dist\bundle.*}  build\{icon.ico,icon.svg}
      runtime\{client.js,packages\...,yuanxi\...}   package.json（version）
      node_modules\electron-updater\...（生产依赖）
  ```

- 数据目录不变：默认状态根 `%USERPROFILE%\.dsh\d01-quant`（`D01_STATE_DIR` 可改）；服务 home=`<根>\state\yuanxi\service`；
  服务日志 `<根>\state\yuanxi\run\app-service.log`；**更新日志** `<根>\state\yuanxi\run\app-update.log`。
  安装/升级只替换 `%LOCALAPPDATA%\Programs\d01-cockpit-desktop`，不触碰状态根；`deleteAppDataOnUninstall:false`，卸载也不删状态根
  （需要时手动删）。
- 首次启动同便携版：自动拉起 YUANSHI（`--no-auto-train --no-auto-promote`，默认 CUDA / CPU 回退）；Python 解析见 §4.3
  （含安装版本机回退 + 用户级 `YUANSHI_PYTHON`）。
- **只有 NSIS 安装版支持应用内更新**：开发模式或便携包（无 `resources/app-update.yml`）→ 更新器状态 `unsupported`，
  `UpdatePill` 不渲染（不显示更新入口、不报错）。

### 11.2 更新源、app-update.yml 与 latest.yml

- 更新源：GitHub Releases（public 仓库 `AeolusJack/d01-cockpit-quant`）。`package.json build.publish`：

  ```json
  [{ "provider": "github", "owner": "AeolusJack", "repo": "d01-cockpit-quant", "releaseType": "release" }]
  ```

  electron-builder 据此在安装包写入 `resources/app-update.yml`（实测）：

  ```yaml
  owner: AeolusJack
  repo: d01-cockpit-quant
  provider: github
  releaseType: release
  updaterCacheDirName: d01-cockpit-desktop-updater
  ```

- electron-updater 6.8.11 GitHub provider（`allowPrerelease=false`）：读
  `https://github.com/AeolusJack/d01-cockpit-quant/releases.atom` 与 `.../releases/latest` 解析最新 tag（如 `v1.0.53`），
  再下载 `https://github.com/AeolusJack/d01-cockpit-quant/releases/download/v1.0.53/latest.yml`，按其中 `path`/`files[].url`
  下载 `D-01-Cockpit-Setup-1.0.53.exe` 并校验 SHA-512/size；`.blockmap` 用于差分下载（首次/无旧包时退化为整包下载）。
- `latest.yml`（`make-installer.mjs` 生成，`--publish never` 也会写）：`version`、`files[].url`、`sha512`、`size`、`path`、
  `sha512`、`releaseDate`。**`path`/`url` 必须与 Release 资产名完全一致**；`version` 为 semver 且大于已装版本。
- Release 必须是**非 draft、非 prerelease 的最新 Release**，且必须包含 `latest.yml`；否则报
  `Cannot find latest.yml ... 404` 或 `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND`。
- 本机网络：`api.github.com` 可直连；`github.com/.../releases/download/...` 需代理 `http://127.0.0.1:7890`。
  更新器依次读 `D01_UPDATE_PROXY` → `HTTPS_PROXY` → `HTTP_PROXY`；都没有时**自动探测 `127.0.0.1:7890` 是否在听**，在听就用它。
  代理只设在 electron-updater 独立 session（`session.fromPartition('electron-updater')`，`proxyBypassRules:'<local>'`），
  不影响渲染层访问 127.0.0.1 的本地 Host/模型服务。`app-update.log` 会记录 `proxy http://127.0.0.1:7890`。

### 11.3 自动检查、状态机与标题栏更新 pill

- 主进程 `createUpdater({getWindows, onBeforeInstall})`：`autoDownload=false`、`autoInstallOnAppQuit=false`、
  `allowPrerelease=false`、`allowDowngrade=false`、`disableWebInstaller=true`、`verifyUpdateCodeSignature` 默认（无
  `publisherName` 时不验签）。`app.whenReady()` 内 `updater.init()` 注册 IPC，`boot()` 后 `updater.autoCheck(3500)`。
- `check()`：`unsupported` → 直接置 `unsupported`；正在 `checking/downloading/downloaded/installing` → 忽略；
  否则 `configureProxy()` → `session.fromPartition('electron-updater').clearCache()`（**clearCache 修复**）→
  `checkForUpdates()`；异常/`error` 事件 → 状态 `error`，旧版本继续运行。
- 状态字段（`getState()`）：`status` ∈ `idle | checking | up-to-date | available | downloading | downloaded | installing | error | unsupported`；
  `currentVersion`、`latestVersion`、`progress`（0–100）、`message`、`releaseName`、`releaseNotes`、`releaseDate`。
- IPC：`ipcMain.handle('d01:update:state'|'d01:update:check'|'d01:update:download'|'d01:update:install')`；状态变化
  `webContents.send('d01:update:state', state)`。preload：`window.d01Desktop.update = {getState, check, download, install, onState(cb)}`
  （保留 `platform`/`setTheme`）。
- UI：`shell/main.jsx` 的 `UpdatePill` 位于 `titlebar` 的 `titlebar-right` 内（`handoff` 之后、主题按钮与「本地运行」pill 之前），
  **不是 fixed 浮层，不遮挡主界面/侧栏**；Windows 原生 overlay 按钮区（右侧约 138px）由 `.platform-win .titlebar` 的
  `padding-right:148px` 预留，pill 在其左侧安全区。实测 1560 宽窗口：`update-pill` rect `x=1071.5..1244.0`
  （宽 172.5、高 26、`y=8.5..34.5`），右缘距窗口右缘 316px，不压原生按钮。浅/深色与各状态样式见 `shell/style.css`。
- pill 文案与点击（实测）：

| 状态 | pill 文案 | 点击 | 备注 |
| --- | --- | --- | --- |
| `idle` | `v1.0.52 · 检查更新` | `check` | 启动初值 |
| `checking` | `v1.0.52 · 检查中…` | 禁用 | 并发保护 |
| `up-to-date` | `v1.0.53 · 已是最新` | `check` | 可手动再查 |
| `available` | `发现新版本 v1.0.53 · 点击更新` | `download` | 蓝色高亮 |
| `downloading` | `正在下载 v1.0.53 · 36%` | 禁用 | 进度来自 `download-progress` |
| `downloaded` | `v1.0.53 已下载 · 重启安装` | `install` | 约 1.2s 后自动进入安装 |
| `installing` | `正在重启并安装更新…` | 禁用 | 约 0.45s 后 `quitAndInstall` |
| `error` | `更新检查失败 · 重试` | `check` | tooltip 显示 `message`；旧版本继续运行 |
| `unsupported` | （不渲染） | — | 便携/开发模式 |

- 下载完成后**无需再点**：`update-downloaded` 置 `downloaded`，1200ms 后自动 `install()`；`install()` 置 `installing`、
  调 `onBeforeInstall()`，450ms 后 `autoUpdater.quitAndInstall(false, true)`。实测 `downloaded` 仅停留约 1.2s。
- 日志：`<stateRoot>\state\yuanxi\run\app-update.log`（追加写）。记录 `updater ready: current=…`、`proxy …`、`state=…`、
  `info Found version …`、`info New version … has been downloaded to …`、`info Executing: …Setup… with args: --updated,--force-run`，
  以及 electron-updater 的 info/warn/error。

### 11.4 点击更新后的完整链路（实测）

1. 点 pill（available）→ `download()` → `downloadUpdate()`；`download-progress` 更新百分比（实测 0→100% 约 12s，代理下载 115 MB）。
2. 下载到 `%LOCALAPPDATA%\d01-cockpit-desktop-updater\pending\D-01-Cockpit-Setup-1.0.53.exe`（SHA-512 校验通过）→
   `update-downloaded` → `downloaded` → 1.2s → `install()`。
3. `onBeforeInstall()`：`quitting=true`、`yuanxi.killSync()`（同步 `taskkill /T /F` 结束自有 YUANSHI 进程树），
   避免 `before-quit` 的异步清理阻塞 NSIS。
4. `quitAndInstall(false,true)` → electron-updater 执行 `…\pending\D-01-Cockpit-Setup-1.0.53.exe --updated --force-run`；
   旧应用退出（自有 Python 服务已停）。
5. NSIS `--updated` 覆盖安装到同一目录并 `--force-run` 重启（实测约 9s）。
6. 新版本自动启动：命令行带 `--updated`（**不保留**原来的 `--remote-debugging-port`）；`app.getVersion()`=1.0.53；
   3.5s 后自动检查 → `up-to-date latest=1.0.53`；自动重启 YUANSHI（新 `runtime/yuanxi`）→ `healthy`（`device=cuda`、
   `unified_active=3`）。
7. 状态根/模型/预测/持仓原样保留；`resources/app/runtime/yuanxi` 为新版本服务代码。

### 11.5 数据/模型保留与升级边界

- 实测默认状态根 `C:\Users\peng\.dsh\d01-quant`：更新后的 1.0.53 元始视图仍为 active `ys-unified-20261217-171257`、
  8 周期表、2 持仓、4 条预测（SOL 多 +0.0908 / BNB 空 -0.0659 / BTC·ETH 空仓）；`state\yuanxi\service\unified\` mtime 保持
  `01:44:23`、`registry.json` 保持 `01:13:26`，未被升级改动。
- 升级只替换 `%LOCALAPPDATA%\Programs\d01-cockpit-desktop`；`%USERPROFILE%\.dsh\d01-quant`（或 `D01_STATE_DIR`）不动。
- **`D01_STATE_DIR` 注意**：本次 52→53 实测走默认状态根（未设 `D01_STATE_DIR`）。若自定义状态根只写在启动时的临时 shell
  环境变量里，经 NSIS `--updated --force-run` 重启后是否保留取决于 `ExecShellAsUser` 的环境传递，本次**未单独实测**；
  需要固定自定义根时，请设**用户级环境变量**（`setx D01_STATE_DIR "D:\d01-state"`）后重新打开应用/登录。`YUANSHI_PYTHON`
  已是用户级变量，重启后正常继承；代码另有 §4.3 回退。
- 升级后不保留旧的 `--remote-debugging-port`；自动化验证用 `D01_SMOKE_*` 环境变量，或关掉重启实例后以
  `--remote-debugging-port=9223` 再次启动（本次这样做）。

## 12. 安装版构建与发布

### 12.1 依赖

- `apps/desktop` 新增：`dependencies.electron-updater ^6.8.11`（**生产依赖**，electron-builder 打进
  `resources/app/node_modules`）、`devDependencies.electron-builder ^26.18.0`。
- electron-builder 首次构建从 GitHub 下载 `7zip`、`nsis-3.0.4.1`、`nsis-resources-3.4.1`、`winCodeSign` 到
  `%LOCALAPPDATA%\electron-builder\Cache`；本机经代理成功（`make-installer.mjs` 未设代理时默认用
  `http://127.0.0.1:7890`、`ELECTRON_GET_USE_PROXY=true`）。Electron 不重新下载：`build.electronDist="node_modules/electron/dist"`；
  `npmRebuild:false`（无原生模块）。
- pnpm 重装后若 `node_modules/electron/dist/electron.exe` 缺失：`node node_modules/electron/install.js` 重新下载 Electron 二进制。

### 12.2 配置（`apps/desktop/package.json` 的 `build`）

- `appId: com.d01.cockpit`、`productName: D-01 Cockpit`、`copyright`、`asar:false`（`runtime/yuanxi`、`electron/*.cjs`
  保持真实文件路径，Python 子进程可读）、`electronDist`、`npmRebuild:false`。
- `directories.output: dist-installer`、`buildResources: build`；`files`: `**/*` + 排除 `dist/**`、`dist-installer/**`、
  `electron-zip/**`、`scripts/**`、`node_modules/.cache/**`、`**/__pycache__/**`、`**/*.pyc`。因此 `electron-updater`
  及其依赖被打进安装版 `resources/app/node_modules`。
- `win`: `icon: build/icon.ico`、`target: [{target:'nsis', arch:['x64']}]`、
  `artifactName: D-01-Cockpit-Setup-${version}.${ext}`（**无空格**）。
- `nsis`: `oneClick:true`、`perMachine:false`、`allowElevation:false`、`allowToChangeInstallationDirectory:false`、
  `createDesktopShortcut:true`、`createStartMenuShortcut:true`、`shortcutName:'D-01 Cockpit'`、`deleteAppDataOnUninstall:false`、
  `runAfterFinish:true`。
- `publish`: GitHub provider（§11.2）。`make-installer.mjs` 以 `--publish never` 只做本地构建与写 `latest.yml`，不自动上传。

### 12.3 构建命令与产物

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$repo = 'C:\deepseek-harness\repos\d01-cockpit-quant'
$d = "$repo\apps\desktop"
Push-Location $d
& $node "$repo\scripts\bundle-client.mjs"   # 仅当 packages/cockpit/client.js 改过（重新生成根 client.js）
& $node build.mjs                           # 构建 shell + 重新复制 runtime/ 与 runtime/yuanxi/
& $node scripts\make-installer.mjs          # electron-builder NSIS + latest.yml；约 20–40s
Pop-Location
```

- **`make-installer.mjs` 不会自动跑 `build.mjs`**：UI / `packages/` / `yuanxi_service` 有改动时，必须先 `node build.mjs`，
  否则安装包里的 `runtime/`、`runtime/yuanxi/` 是旧快照。本次 1.0.52、1.0.53 构建前均执行了 `build.mjs`。
- 实测耗时：1.0.52 首次（含 7zip/nsis 下载）约 37s；1.0.53 热缓存重建约 20–30s（exe 01:52:25、latest.yml 01:52:30）。
- 产物（`apps/desktop/dist-installer/`）：
  - `D-01-Cockpit-Setup-<version>.exe`、`D-01-Cockpit-Setup-<version>.exe.blockmap`、`latest.yml` —— **只上传这三个**
  - `win-unpacked/`、`d01-cockpit-desktop-<version>-x64.nsis.7z`、`builder-debug.yml` 是中间产物，勿上传。
- 建议把 `dist-installer/` 加入 `apps/desktop/.gitignore`（安装包 115 MB 不进 git，发布走 GitHub Releases）；
  **本次未改 `.gitignore`，提交前请 lead 处理**。

### 12.4 发布新版本步骤（每次迭代）

1. UI 改动先 `node scripts/bundle-client.mjs`；服务端改动确认测试通过。
2. 改 `apps/desktop/package.json` 的 `version` 为**新的 semver**（如 `1.0.54`；必须大于 GitHub 最新 Release，
   否则已装客户端视为 `up-to-date`）。**不要复用已发布的版本号发不同二进制**——electron-updater 只比较版本号。
3. `node build.mjs`（复制最新 `client.js`、`packages/`、`yuanxi_service/` 到 `runtime/`）。
4. `node scripts/make-installer.mjs`（或 node 在 PATH 时 `pnpm run installer:win`）→ `dist-installer/D-01-Cockpit-Setup-<version>.exe`、
   `.blockmap`、`latest.yml`。
5. 校验：exe SHA-256；`latest.yml` 的 `version`/`path`/`size`/`sha512`；`win-unpacked/resources/app-update.yml` 指向 GitHub；
   `win-unpacked/resources/app/package.json` 版本；`runtime/yuanxi/yuanxi_service/*.py`、`runtime/client.js` 与源码哈希一致。
6. GitHub 创建 Release：tag `v<version>`（如 `v1.0.54`），**非 draft、非 prerelease**；上传
   `D-01-Cockpit-Setup-<version>.exe`、`D-01-Cockpit-Setup-<version>.exe.blockmap`、`latest.yml`（资产名与 `latest.yml`
   中 `url` 完全一致）。
7. 确认它是 latest：`https://api.github.com/repos/AeolusJack/d01-cockpit-quant/releases/latest` 的 `tag_name`；
   `.../releases/latest` 302 指向新 tag；`.../releases/download/<tag>/latest.yml` 可下载（本机走代理）。GitHub web
   `releases/latest` 的 302 有缓存延迟（本次约 1–2 分钟）；最终版更新器每次检查前 `clearCache()`，仍提示旧 tag 时稍等或重启应用。
8. 本地回归：装上一版安装包 → 启动 → 自动检查/点 pill → 更新 → 重启后核对版本、pill、`/health`（cuda、`unified_active`）、
   元始数据与状态目录。
9. 把安装包放桌面/下载目录（由 lead 负责最终放置与发布资产）。

### 12.5 1.0.53 Release 资产与替换说明（历史）

> 1.0.53 历史，保留；1.0.54 资产见 §16.1。

- Release：`v1.0.53` — https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.53
  （`D-01 Cockpit v1.0.53 — Windows 安装版（应用内更新）`；`published_at=2026-12-17T17:49:26Z`；非 draft/prerelease；当时 latest，现 latest 为 `v1.0.54`）。
- **最终资产（含 clearCache 的最终重建版，已替换旧资产）**：

| 资产 | 大小 | SHA-256 |
| --- | --- | --- |
| `D-01-Cockpit-Setup-1.0.53.exe` | 115,399,654 | `9DB12CBCEFB36CD38B730B51ABBF6A4938A35F9ACC983122A6A96C03D0816E6D` |
| `D-01-Cockpit-Setup-1.0.53.exe.blockmap` | 121,304 | `DF18271EF35A1999E7453742E738A2E9B41053CB81E42D281369D07BA6510352` |
| `latest.yml` | 356 | `D3F0CC91448B80419618549C183C7C7070599C39892469AD45B31CEC056D3356` |

  `latest.yml`：`version: 1.0.53`、`path: D-01-Cockpit-Setup-1.0.53.exe`、`size: 115399654`、
  `sha512: U8cW9TD8nNxUYXvZKyFhMr0/9g78jgzi/T+JSmhirSD9kCqcOoHwlJrRlp5ynqezFA0JIsX20y2GmNca7WGjQA==`、
  `releaseDate: '2026-12-17T17:52:30.780Z'`。
- **被替换的旧 1.0.53 资产（仅用于 52→53 实测）**：exe 115,399,530 字节、SHA-256
  `1614939BCC88BD68F78B57E31683848CB85BCE63CF9ADB01B0496C801B1D64B9`；`latest.yml` sha512
  `lrQL/nDhNbTHU2KWUwSY0f2ilhJqtM9ltONbf8mUIY9Gq+C9XSxHuRXRz8Q3CGa2KoJ6OmM9tgJ0vWsCKhlNyA==`。
  它没有 `clearCache()`，在“先检查（新 Release 尚未生效）→ 发布后同进程重试”时会继续读到旧 tag（§13.2、§14）。
  lead 完成 52→旧 1.0.53 实测后，用最终重建版替换了 Release 三个资产；随后关闭旧 1.0.53 并**静默重装最终 1.0.53**
  完成最终验证（§13.4）。
- `1.0.52` 基线（未上传 Release）：exe 115,399,490 字节、SHA-256
  `D4D9974948D22E9F0AD07FB2E21FDE298642D3E265DACFD389C7DD9171779CDC`；blockmap 121,253 字节、SHA-256
  `8A0488D1E359180C9FDBF4BC2AFC2DB18C8420C108366C464FE6A046E04EF54F`。其 `latest.yml` 被 1.0.53 构建覆盖，未保留。
- 所有释出物均**未签名**；SmartScreen 可能提示。

## 13. 1.0.52 → 1.0.53 实测记录与最终重建版验证（1.0.53 历史）

> 1.0.53 历史，保留不回改；1.0.54 的更新实测见 §16。

### 13.1 环境与前置

- Windows；安装目录 `%LOCALAPPDATA%\Programs\d01-cockpit-desktop`；默认状态根 `C:\Users\peng\.dsh\d01-quant`
  （已同步 unified demo 状态：active `ys-unified-20261217-171257`、2 持仓、4 预测）；用户级
  `YUANSHI_PYTHON=C:\deepseek-harness\.venv\Scripts\python.exe`；代理 `http://127.0.0.1:7890`（更新器自动探测）；
  Electron 来自 `node_modules/electron/dist` / `%LOCALAPPDATA%\electron\Cache`。
- 1.0.52 静默安装：`D-01-Cockpit-Setup-1.0.52.exe /S` → 7.5s；桌面/开始菜单快捷方式创建；`resources/app-update.yml` 正确；
  `runtime/client.js` `8C21198F…`、`unified.py` `BF8DFD5C…`、`httpserver.py` `512FA4BD…`；exe FileVersion 1.0.52。
- 52→53 实测使用 lead 启动的 1.0.52 实例（PID 38504，`--remote-debugging-port=9222`，默认状态根）；desktop-dev 通过 CDP
  驱动标题栏 pill 点击并截图（测试脚本在 `C:\deepseek-harness\desktop-demo-state\update-test\`，不随仓库发布）。

### 13.2 时间线（2026-12-18，+08:00；UTC 见 `app-update.log`）

| 时间 | 事件 |
| --- | --- |
| 01:48:14–19 | 构建 1.0.52：Setup 115,399,490 字节、blockmap、latest.yml；未上传 |
| 01:48:37–45 | 静默安装 1.0.52（7.5s）；快捷方式/卸载项就绪 |
| 01:48:49–53 | 构建旧 1.0.53（exe 115,399,530）供实测；`latest.yml` 指向 1.0.53 |
| 01:49:07–14 | 首次启动已装 1.0.52（desktop-dev 的 `demo-state` 测试实例）；3.5s 自动检查时 v1.0.53 Release 尚未上传 → 最新 Release 是旧 `yuanshi-unified-win-20261218`（无 latest.yml）→ `error: Cannot find latest.yml ... 404`；pill「更新检查失败 · 重试」（截图 `update-error-before-release.png`） |
| 01:49:26 | lead 上传 `v1.0.53` Release（旧 1.0.53 资产） |
| 01:49:48、01:50:35 | 同一 1.0.52 进程内两次点 pill 重试仍报旧 tag 404：GitHub web `releases/latest` 302 在 updater session 中被缓存；**未加 `clearCache()` 的旧 1.0.53 无法在同进程内恢复** |
| 01:51:47 | lead 启动已装 1.0.52（PID 38504，默认状态根，CDP 9222）；desktop-dev 关闭并行的 `demo-state` 测试实例，只保留该实例 |
| 01:51:51→54 | 新进程自动检查（自动探测代理 7890）→ `available 1.0.53`；pill「发现新版本 v1.0.53 · 点击更新」；01:52:28 截图 `update-available.png` |
| 01:52:31 | 点 pill → `downloading 0%`；01:52:34–43 进度 9→23→36→50→62→73→85→91→95→100%；01:52:37 截图 `update-downloading.png`（36%） |
| 01:52:43.597 | `downloaded`：`New version 1.0.53 has been downloaded to C:\Users\peng\AppData\Local\d01-cockpit-desktop-updater\pending\D-01-Cockpit-Setup-1.0.53.exe`；截图 `update-downloaded.png` |
| 01:52:44.807 | 自动 `install()` → `installing`（截图 `update-installing.png`）；01:52:45.338 `quitAndInstall(false,true)` → `Executing: ...\pending\D-01-Cockpit-Setup-1.0.53.exe with args: --updated,--force-run`；旧应用退出、自有 YUANSHI 服务停止 |
| 01:52:54 | NSIS 完成并重启（PID 40188，参数 `--updated`；约 9s 安装）；安装目录 `package.json`=1.0.53、exe FileVersion 1.0.53 |
| 01:52:55.334 | 新版本 `updater ready: current=1.0.53` |
| 01:52:56→59 | 自动找 Python（`C:\deepseek-harness\.venv\Scripts\python.exe`）→ spawn（home 默认状态根）→ 01:52:59.308 `healthy after 1630 ms (device=cuda, active=ys-perps-0.2.0)`；`/health`：`device=cuda`、RTX 4060 Ti、`unified_active=3`、`cuda_available=true` |
| 01:53:00.920 | 自动检查：`Update for version 1.0.53 is not available (latest version: 1.0.53, downgrade is disallowed)` → `up-to-date` |
| 01:53:19 | 关闭 40188，以**干净环境**（仅用户级 `YUANSHI_PYTHON`；无 `D01_STATE_DIR`/`HTTPS_PROXY`/`--no-sandbox`）重启已升级 1.0.53（PID 38948，`--remote-debugging-port=9223`）；`/health` cuda、home 默认根、`unified_active=3`；01:53:23–24 自动检查 up-to-date；pill「v1.0.53 · 已是最新」；元始页数据完整（截图 `after-update-1.0.53.png`、`after-update-1.0.53-main.png`） |
| 01:54:19 | lead 关闭旧 1.0.53，**静默重装最终重建版 1.0.53**（含 clearCache，exe 115,399,654）；新进程 PID 26404（`--remote-debugging-port=9222`）；01:54:24→26 自动检查 up-to-date；01:54:24.129 服务 `healthy after 1614 ms (device=cuda)` |

### 13.3 结果核对（52→53）

- 版本：安装目录 `resources/app/package.json` 自 01:52:55 起为 **1.0.53**；exe FileVersion 1.0.53；`app.getVersion()`=1.0.53。
- pill：`发现新版本 v1.0.53 · 点击更新` → `正在下载 v1.0.53 · 36%` → `v1.0.53 已下载 · 重启安装` →
  `正在重启并安装更新…` → 重启后 `v1.0.53 · 已是最新`。
- CUDA/服务：重启后 `/health` `device=cuda`、`gpu_name=NVIDIA GeForce RTX 4060 Ti`、`torch_version=2.6.0+cu124`、
  `unified_active=3`、`unified_device=cuda`；`app-service.log` 的 `healthy after 1630 ms`、
  `home=C:\Users\peng\.dsh\d01-quant\state\yuanxi\service`；`app-update.log` 的 `up-to-date`。
- 状态/模型保留：元始页 active `ys-unified-20261217-171257`、统一模型 8 周期表/验证门 3 通过·5 未过/4h 曲线；
  当前预测 4 条（SOL 做多 +0.0908、BNB 做空 -0.0659、BTC/ETH 空仓）；`纸面 · 待机 · 持仓 2`；
  `state\yuanxi\service\unified\` mtime 01:44:23、`registry.json` 01:13:26 未变。
- 干净环境重启（无 `D01_STATE_DIR`、无进程级 `YUANSHI_PYTHON`、无代理 env）：仍由用户级 `YUANSHI_PYTHON` 找到 venv 并拉起
  CUDA 服务；更新器自动探测 7890 代理并 `up-to-date`；说明从桌面/开始菜单快捷方式打开安装版可用。

### 13.4 最终重建版（含 clearCache）验证

- 只读核对（01:54:19 之后）：安装目录 `package.json`=1.0.53、exe FileVersion 1.0.53；`resources/app/electron/updater.cjs`
  SHA-256 前缀 **`7830E8B72FC05F0F`**（与 repo 一致；旧 1.0.53 为 `7BBE7A7ED4BD8B90`）；进程 PID 26404（CDP 9222）；
  `app-update.log`：`17:54:20.162 updater ready: current=1.0.53` → `17:54:24.695 proxy …` →
  `17:54:26.655 Update for version 1.0.53 is not available (latest version: 1.0.53…)` → `state=up-to-date`；
  `app-service.log`：`17:54:24.129 healthy after 1614 ms (device=cuda…)`；`/health`：`device=cuda`、home 默认状态根、
  `unified_active=3`。
- 最终重建版只改 `electron/updater.cjs` 的检查流程（`clearCache`）并重新打包，版本号仍为 1.0.53。已装旧 1.0.53 的客户端
  不会把“同版本新二进制”当更新（`up-to-date`），所以 lead 是手动关旧 1.0.53 → 静默安装最终 1.0.53；**后续正式发版必须递增
  版本号**（§12.4）。Release 资产已替换为最终版：API `digest`：exe `sha256:9db12cbc…`、blockmap `sha256:df18271e…`、
  latest.yml `sha256:d3f0cc91…`。

### 13.5 证据路径

- 仓库内：`docs/demo/05-update-available.png`、`docs/demo/06-update-downloading.png`、`docs/demo/07-updated-1.0.53.png`
  （最后一张为更新重启后的元始/统一模型 + `v1.0.53 · 已是最新`）。
- 本机完整证据（位于 `C:\deepseek-harness\demo\`，不随仓库）：`update-error-before-release.png`、`update-available.png`、
  `update-downloading.png`、`update-downloaded.png`、`update-installing.png`、`after-update-1.0.53-main.png`、
  `after-update-1.0.53.png`、`after-update-1.0.53.txt`、`update-history.jsonl`、`update-app-update.log`、`update-app-service.log`。
- 运行日志：`C:\Users\peng\.dsh\d01-quant\state\yuanxi\run\app-update.log`、`app-service.log`。
- 测试脚本/状态：`C:\deepseek-harness\desktop-demo-state\update-test\{drive-update.mjs,cdp.mjs,cdp9223.mjs,update-history.jsonl}`；
  安装包：`apps/desktop/dist-installer/`。

### 13.6 本次未覆盖

真实屏幕上的更新 pill 外观（CDP/`capturePage` 截图是网页内容，不含 Windows 原生 overlay 按钮；pill 属网页内容故可见）；
真实 SmartScreen/UAC 提示（未签名；per-user 无 UAC 弹窗）；自定义 `D01_STATE_DIR` 跨 NSIS 重启的继承（仅默认根实测）；
回滚/降级（`allowDowngrade=false`，未做）；差分下载成功路径（首次为整包；blockmap 已上传）；同版本重复发布的支持（不支持，
仅记录）；macOS 安装版（未做）；1.0.53 更新失败后自动回滚（仅确认失败保留旧版本，未构造失败注入）。

## 14. 更新故障排查

| 现象 | 可能原因 / 处理 |
| --- | --- |
| pill「更新检查失败 · 重试」，`app-update.log` 写 `Cannot find latest.yml ... (旧 tag)/latest.yml: 404` | 最新 Release 不是预期的 `v1.0.53`（仍是旧 release / draft / prerelease），或刚发布时 GitHub web `releases/latest` 302 仍有缓存。确认 `https://api.github.com/repos/AeolusJack/d01-cockpit-quant/releases/latest` 的 `tag_name`，以及 `releases/download/<tag>/latest.yml` 可下载；等 1–2 分钟再点 pill。**最终版每次 `check()` 前 `clearCache()`**；旧 1.0.53/旧 1.0.52 进程若卡在旧 tag，重启应用再试。本机下载需代理 `http://127.0.0.1:7890`。 |
| 报 `ERR_UPDATER_CHANNEL_FILE_NOT_FOUND` / `Cannot find latest.yml` | Release 缺 `latest.yml`，或资产名与 `latest.yml` 中 `url`/`path` 不一致。重新上传三个资产（exe、blockmap、latest.yml）；确认 non-draft/non-prerelease 且为 latest。 |
| 报网络错误 `net::ERR_*` / 超时 | `github.com` 下载需代理；更新器读 `D01_UPDATE_PROXY`/`HTTPS_PROXY`/`HTTP_PROXY`，都没有时自动探测 `127.0.0.1:7890`。若代理不在 7890 或未开：设 `D01_UPDATE_PROXY=http://127.0.0.1:7890`（或实际代理）后重启应用；看 `app-update.log` 是否有 `proxy …`。 |
| 下载到一半失败 / pill 变回「更新检查失败 · 重试」 | 旧版本继续运行；点 pill 重试（`error → check` → available → download）。必要时关应用后清 `%LOCALAPPDATA%\d01-cockpit-desktop-updater\pending\` 再试。 |
| 下载完没安装 / 停在 downloaded | `downloaded` 约 1.2s 后自动 `install()`；也可点 pill「重启安装」。看 `app-update.log` 是否出现 `Install on explicit quitAndInstall` / `Executing: … --updated,--force-run`；安装程序被安全软件拦截时放行后重试。 |
| 安装后版本号没变 | 看安装目录 `resources/app/package.json`。仍 1.0.52 → NSIS 没跑完（被拦截/文件被占用），重装 Setup；已是 1.0.53 但刚被同版本新二进制替换 → 预期（同版本不更新），重跑新 Setup 或等下一版本。 |
| 更新后元始“服务未连接” | 看当前状态根下 `state\yuanxi\run\app-service.log` 的 `looking for Python`/`using Python`/`spawned`/`healthy`；Python 解析见 §4.3；本机建议用户级 `YUANSHI_PYTHON`；检查 8787 是否被旧进程占用。 |
| 更新后模型/持仓/账本不见 | 更新不删状态；多半是状态根变了：默认 `%USERPROFILE%\.dsh\d01-quant`；临时 shell 的 `D01_STATE_DIR` 经 NSIS 重启可能不保留。用 `app-update.log` 所在目录或 `/health` 的 `home` 判断当前根；固定自定义根请设**用户级** `D01_STATE_DIR`。 |
| 安装版不显示更新 pill | 仅安装版（存在 `resources/app-update.yml`）显示；1.0.51 便携包/开发模式不显示（`unsupported`）。安装版不显示时确认 `resources/app-update.yml` 存在与 preload 加载（`window.d01Desktop.update`）。 |
| 更新后 `--remote-debugging-port` 没了 | NSIS `--updated --force-run` 重启只带 `--updated`；需要 CDP 时关闭后以 `--remote-debugging-port=9223` 重启，或用 `D01_SMOKE_*` 自动截图。 |
| 更新日志/缓存位置 | `<stateRoot>\state\yuanxi\run\app-update.log`（默认 `C:\Users\peng\.dsh\d01-quant\state\yuanxi\run\app-update.log`）；`%LOCALAPPDATA%\d01-cockpit-desktop-updater\`（`pending\D-01-Cockpit-Setup-<version>.exe`）。 |
| 日志出现 `sha512 checksum mismatch after differential download` / `Cannot download differentially, fallback to full download` | 差分下载校验失败后 electron-updater **自动回退整包下载**（仍校验新包 SHA-512），最终可正常更新。1.0.53→1.0.54 实测遇到：旧版 blockmap 与本地缓存的 `installer.exe` 不一致（1.0.53 Release 资产曾被同版本替换），进度条会先到 100% 再回到 0/11% 重新走完（约多花 8s）。不是失败；想避免可先关应用清 `%LOCALAPPDATA%\d01-cockpit-desktop-updater\` 缓存再更新。 |
| 更新重启后元始页先显示「当前没有可用模型信号，已自动回退到经典规则策略 · 原因：服务不可用」，几秒~15s 后恢复「服务健康」 | 重启后第一轮 status 轮询早于模型服务 8787 就绪，取到 `service_unavailable` 的瞬时快照；下一轮 15s 轮询或点「立即刷新」即恢复（1.0.54 实测 02:13:30→02:13:45）。不是更新失败；截图前等 `/health` 就绪 + 15s。 |

## 15. 引擎命名、CPU 回退与规则回退（1.0.54 起）

> 1.0.54 统一了「引擎」与「模型版本」的命名，并新增 `engine=rules`、`autoFallback`/`fallbackEngine`、无 CUDA 的
> CPU 提示与元始页「运行与回退」卡片。平台实现见 `packages/d01-quant/quant/config.js`、
> `packages/d01-quant/quant/yuanxi/provider.js`、`packages/d01-quant/index.js`；UI 见 `packages/cockpit/client.js`；
> 跨平台/无 GPU/Mac 的通用说明见 [`RUNTIME-COMPATIBILITY.md`](RUNTIME-COMPATIBILITY.md)。本节是 Windows 应用侧的事实摘要。

### 15.1 引擎 `yuanshi` 与版本 `ys-unified-*` 的关系

- **引擎标识**（`yuanxi.engine`）回答“由谁产生方向/仓位信号”；**模型版本**（如 `ys-unified-20261217-171257`）是训练产物。
  1.0.53 及以前，UI 同时显示 `引擎 unified` 与 `统一模型版本 ys-unified-…`，容易读成两个 unified；1.0.54 起：
  - 引擎 chip 统一显示 **`引擎 yuanshi`**（`engineKind` 把旧 `unified` 归一化为 `yuanshi`）；版本仍显示
    `统一模型版本 ys-unified-…`。模型家族名 `YuanShi-Unified` / 卡片标题 `统一模型效果`、接口 `/v1/unified/*`、
    模型 `kind:'unified'` / `profiles` 字段是**内部家族名**，保留不改。
  - `config.json` 里旧值 `engine:'unified'` 仍能读，归一化为 `yuanshi`；元始页/`POST /d01/api/yuanxi/config` 保存时写
    `yuanshi`；缺失/未知值 → `yuanshi`（`normalizeYuanxiEngine`）。**无需手动迁移配置**。
  - 旧 `mtf`、`ys` 仍可显式使用；`rules` 为 1.0.54 新增。切到 `mtf`/`ys`/`rules` 不删除已训练模型与状态。
- 出厂默认（`config.js`）：`enabled:false`（未启用时旧策略与账本不变）；启用后 `engine:'yuanshi'`、
  `autoFallback:true`、`fallbackEngine:'rules'`、`timeframe:'12h'`、`horizonBars:1`。
- **1.0.53→1.0.54 实测的默认状态根配置仍是旧字段**：`config.json` 里 `engine:'unified'`、没有 `autoFallback`/
  `fallbackEngine`（mtime 01:23:30 未改；`timeframe:'4h'`、`enabled:true`）。1.0.54 读入后归一化为 `yuanshi`、
  `autoFallback:true`、`fallbackEngine:'rules'`；元始页实际显示 `引擎 yuanshi`、`运行引擎 yuanshi · 统一模型（默认）`、
  自动回退已勾选、`模型不可用时 rules · 回退到经典规则策略（默认）`（§16.2）。**旧配置无需手改即可升级**。

### 15.2 设备：GPU / CPU / 无 NVIDIA / macOS

- **设备层与回退层独立**：CPU 不是切换到规则引擎的条件。没有 GPU 或强制 CPU 时仍跑统一模型 `yuanshi`
  （`ys-unified-*`），只是更慢；只有“模型没有有效信号”才进入回退（§15.3）。
- 取值：`YUANSHI_DEVICE=auto|cuda|cpu`（桌面/脚本环境变量）或服务 `--device`；默认 `auto`：
  `torch.cuda.is_available()` 为真 → CUDA，否则 CPU。桌面自动启动服务**不设置** `YUANSHI_DEVICE`，原样继承用户环境。
  - **NVIDIA + CUDA 版 torch**（本次 `torch 2.6.0+cu124`、RTX 4060 Ti）：`/health` `device=cuda`、`cuda_available=true`、
    `gpu_name=…`；元始页显示 `GPU · CUDA` 与绿色 `GPU · CUDA 运行中` 提示；1.0.54 实测环境即此。
  - **无 NVIDIA / AMD / Intel 核显 / 无独显（CPU 版 torch）**：自动 CPU（`device=cpu`、`cuda_available=false`、
    `gpu_name=null`）；统一模型仍可训练/推理，慢一些；元始页提示「未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行」。
  - **有 GPU 但想省电/避驱动问题**：设**用户级** `YUANSHI_DEVICE=cpu`（`setx YUANSHI_DEVICE cpu`）后重启应用/服务；
    设备标签 `CPU（已强制）`，提示「检测到 CUDA，但当前被强制使用 CPU」；移除该变量并重启恢复 GPU。
  - `YUANSHI_DEVICE=cuda` 而 CUDA 不可用：不会静默按 GPU 算；先 `python -c "import torch; print(torch.cuda.is_available())"`，
    改回 `auto`/`cpu` 或装 CUDA 版 torch。
  - `YUANSHI_DEVICE` 只影响统一模型（`yuanshi`）；legacy `ys`/`mtf` 固定 CPU（`/health` 的 `legacy_device=cpu`）。
- 数据来源：`/health` 的 `device`、`cuda_available`、`gpu_name`、`torch_version`、`torch_cuda_version`、
  `unified_device`、`legacy_device` → 平台 status 的 `service.{device,cudaAvailable,gpuName,torchVersion,torchCudaVersion}`。
  元始页设备标签：`GPU · CUDA` / `CPU（无 CUDA）` / `CPU（已强制）` / `CPU（未上报 CUDA 状态）` / `—`。
  `device=cpu` + `cudaAvailable=false` → 无 CUDA 提示；`device=cpu` + `cudaAvailable=true` → 强制 CPU 提示；
  `cudaAvailable` 缺失 → 不误报“无 CUDA”。
- **设备显示（最终 1.0.54 重建版修正）**：统一模型卡的「设备」优先显示**运行设备**（`/health.device`；无 GPU → `CPU`，
  `GPU · CUDA` 仅在实际 CUDA 运行时显示），模型训练设备放 tooltip `训练设备`。初版 1.0.54 在 CPU 模式下该卡仍显示训练设备
  `GPU · CUDA`（与“未检测到 CUDA / CPU 运行”提示矛盾），已修；截图 `docs/demo/11-cpu-no-cuda.png`（设备卡 `CPU`）、
  `14-cpu-forced.png`（`CPU（已强制）`）、`15-gpu-yuanshi-final.png`（`GPU · CUDA`）。
- **macOS**：没有 1.0.53/1.0.54 的 Windows 安装版；统一模型在 Apple Silicon/Intel Mac 上 `auto` → CPU（无 CUDA），
  用 DSH 插件或仓库 `.sh` 脚本 + CPU 版 torch；回退规则相同。macOS 上不要下载 `D-01-Cockpit-Setup-*.exe`；
  `apps/desktop` 的 `npm run dmg` 是旧 macOS 开发构建线（1.0.6），与 Windows 1.0.54 更新通道无关。
- **Windows 但没装 Python/torch**：应用仍能打开（自动服务失败不阻塞窗口）；元始页显示服务未连接；默认回退 `rules`
  （或显式 `engine=rules`）让经典规则继续；要模型则装 Python 3.12 + numpy + torch（CPU 版即可；NVIDIA 可装
  `requirements-gpu.txt` 的 cu124）或用 `YUANSHI_PYTHON`。
- **实测边界**：本次 1.0.54 实机验证全部在 RTX 4060 Ti + CUDA 上；无 GPU 自动 CPU / 强制 CPU 路径由服务既有实现与测试覆盖
  （`test_unified.py` 的显式 cpu 与 cuda 不可用回退；合成 8-profile 旧记录 CUDA 22.1s vs CPU 47.3s），
  **未在真实无 GPU Windows 机器或 Mac 上跑 1.0.54 全流程**；无 GPU 提示由 UI 代码/测试覆盖。详见 RUNTIME-COMPATIBILITY.md §3、§7。

### 15.3 `engine=rules`、`autoFallback` 与 `fallbackEngine`

| `engine` | 含义 | 用不用模型信号 | 设备 |
| --- | --- | --- | --- |
| `yuanshi`（默认） | 统一模型（按当前 timeframe/horizonBars 取 active；版本 `ys-unified-*`） | 有有效预测时用；无则按回退配置 | GPU 优先，CPU 可回退 |
| `mtf`（legacy） | 逐周期模型 | 同上 | CPU |
| `ys`（legacy） | 43 因子、1h bar、8h 持有永续模型 | 同上 | CPU |
| `rules` | 经典 D-01 规则策略（原来未启用 YUANSHI 时的组合/规则） | 不用模型；服务/GPU 仅参考 | 不涉及 |

- `autoFallback` 默认 `true`；`fallbackEngine` 默认 `'rules'`，可选 `'flat'`。**仅当模型引擎没有有效模型信号时触发**：
  模型服务不可用/未启动、当前 profile 没有 active 模型、预测全部无效/`skipped`、当前不在有效窗口、无有效信号等。
  CPU-only 不是回退原因；有 CPU 但模型有效时仍用模型。
  - `autoFallback=true` + `fallbackEngine='rules'`（默认）：新开仓/方向来源回退到经典 D-01 规则策略（引擎让位给 classic
    combiner）；模型恢复并给出有效预测后自动切回模型。
  - `autoFallback=true` + `fallbackEngine='flat'`：模型桥保持负责、不开新仓；已有仓位按 D-01 既有风控/止损目标与
    `stalePolicy` 管理；模型恢复后自动恢复。
  - `autoFallback=false`：不回退到规则；模型无信号时保持不开新仓（等同 flat 效果），状态带 `wouldFallback:true`；
    元始页提示「自动回退已关闭」。
  - `engine=rules`：从头到尾用经典规则，不看模型信号、不等模型恢复；`prepareYuanxi` 直接返回 `enabled:false, engine:'rules'`，
    状态 `fallback:{active:true, from:'rules', to:'rules', reason:'rules_engine'}`。桌面仍会尝试自动启动 YUANSHI 服务
    （与引擎无关），`rules` 下它只作参考；没 Python/服务未连也不影响规则引擎。
  - 回退**不会清理账户/持仓/模型/账本**；已有仓位继续由既有风控/止损/目标/账本管理；`flat` 只是不开新仓。模型侧
    `stalePolicy=flatten` 触发时仍按原过期规则；具体某一轮看元始页 banner 与 runner 日志。
- 状态字段：`/d01/api/yuanxi/status` 增加归一化后的 `engine` 与 `fallback`：`{active, from, to, reason, wouldFallback?}`；
  `reason` 可为 `rules_engine`、`service_unavailable`、`no_active_model`、`no_valid_forecast`、`no_valid_signal`、
  `fallback_disabled`（运行时的 `model_error` 仅原样显示）。`service` 增加 `cudaAvailable`、`gpuName`、`torchVersion`、
  `torchCudaVersion`（`device` 已在 1.0.53 有）。
- 配置方式（三选一；保存后下一轮 tick 生效，修改引擎不删模型/状态）：
  1. 元始页「运行与回退」卡片（见 §15.4）；保存走相对地址 `POST /d01/api/yuanxi/config`，body 恰为
     `{engine, fallbackEngine, autoFallback}`。
  2. 直接改 `<状态根>\state\config.json` 的 `yuanxi.engine` / `autoFallback` / `fallbackEngine`（改前备份；应用/服务重读后生效）。
  3. 脚本：`start-yuanshi-paper.ps1 -Engine yuanshi|mtf|ys|rules` / `node scripts/yuanshi-control.mjs start-paper --engine ...`
     （旧 `unified` 仍接受并归一化）；脚本没有单独 fallback 参数，用界面/配置或 `config.json`。
  - **端口注意**：`/d01/api/yuanxi/config` 由 D-01 Host 提供（桌面应用为随机端口，DSH 内面板走 DSH 地址）；
    8787 是 YUANSHI **模型服务**端口，不是 D-01 的配置接口。手工调用请用实际 Host 地址，或直接改 `config.json`。

### 15.4 元始页提示与「运行与回退」卡片

- 顺序：`statusCard → runBanner → unifiedCard → runCard → configCard → forecastCard → modelCard → jobsCard`；
  banner 在元始页顶部、服务状态下方，不遮主内容、无关闭按钮；各项带 `data-run-banner` 属性，运行卡片设备标签带
  `data-run-device`，便于自动化/截图核对。
- banner（zh，1.0.54 实测以界面为准）：
  - `engine=rules`：**当前为经典规则策略引擎（yuanxi.engine=rules）**——模型不参与、可在下方切回 `yuanshi`；`rules` 下不再误报 CPU/回退提示。
  - 无 CUDA（`device=cpu`、`cudaAvailable=false`，非 rules）：**未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行**
    （legacy 模型为「…模型正在 CPU 运行」）；提示装 CUDA 版 torch 或继续 CPU / 改 `engine=rules`。
  - 有 CUDA 但强制 CPU（`device=cpu`、`cudaAvailable=true`）：**检测到 CUDA，但当前被强制使用 CPU**——移除 `YUANSHI_DEVICE=cpu` 并重启。
  - CUDA 状态未上报且 CPU：**当前设备为 CPU（未上报 CUDA 状态）**。
  - 回退 rules：**当前没有可用模型信号，已自动回退到经典规则策略**（`原因：…` 服务不可用/无 active 模型/当前无有效预测/当前无有效信号；模型恢复自动切回）。
  - 回退 flat：**当前没有可用模型信号，回退为不开新仓（flat）**。
  - 自动回退关闭：**模型暂无可用信号，且自动回退已关闭（autoFallback=false）**——当前不会开新仓。
  - GPU 正常：绿色小条 **GPU · CUDA 运行中**（`data-run-banner="gpu-ok"`）；1.0.54 起在 GPU 正常时也显示，用于确认设备。
- 「运行与回退」卡片（zh）：标题 `运行与回退`；右上只读 `推理设备: GPU · CUDA / CPU（无 CUDA） / CPU（已强制） /
  CPU（未上报 CUDA 状态）`；`运行引擎` 下拉：
  `yuanshi · 统一模型（默认）` / `mtf · 逐周期模型（旧）` / `ys · 旧 8h 模型` / `rules · 经典规则策略（不用模型）`；
  `模型不可用时` 下拉：`rules · 回退到经典规则策略（默认）` / `flat · 不开新仓`；`模型不可用时自动回退` 复选框；
  `保存运行设置` 按钮（保存中显示 `保存中…`，成功提示 `运行设置已保存`）；说明「保存后下一轮 tick 生效；修改引擎不会删除模型或状态。」
  与「引擎 yuanshi 使用统一模型家族；版本前缀 ys-unified-* 是模型家族/训练版本，不是引擎名。切到 mtf / ys / rules 不会删除模型或状态。」；
  底部设备说明：默认 `YUANSHI_DEVICE=auto`（有 CUDA 用 GPU，否则 CPU）；强制 CPU 设 `YUANSHI_DEVICE=cpu`；强制/恢复 GPU 设
  `auto` 或 `cuda`；修改后需重启应用/服务；Mac / 无 NVIDIA 可继续 CPU 或改用 `engine=rules`。
- 统一模型卡片头部：`引擎 yuanshi` + `统一模型版本 ys-unified-…`（不再出现 `引擎 unified` 与 `ys-unified-…` 的重复读法）；
  模型家族 `YuanShi-Unified` 与 `/v1/unified/*` 保留为家族名。

### 15.5 1.0.54 与 1.0.53 的关系

- 1.0.54 = 1.0.53 的更新通道（electron-updater/NSIS/GitHub provider/clearCache 不变，§11–§14 仍适用）+ 引擎命名与回退/CPU
  提示 UI（新 `client.js` bundle）+ 最新 `runtime/yuanxi`；安装/更新/数据目录机制不变。
- `v1.0.54` 发布后成为最新 Release（`v1.0.53` 保留可下载，但不再是最新）；1.0.53 的构建/实测记录保留在 §12.5、§13 不回改。
- 1.0.53→1.0.54 的更新实测用的是**初版 1.0.54**（115,406,574 / `24F9D785…`）；实测后 lead 修 CPU 设备显示、重建并把 Release
  三资产替换为**最终重建版**（115,406,677 / `BA730C94…`）。同版本二进制不会自动更新，最终版经静默重装交付（§16.4）。
- 1.0.53→1.0.54 的实测、1.0.54 安装包/Release、CPU/规则/回退实拍见 §16。

## 16. 1.0.54 安装包、Release 与 1.0.53 → 1.0.54 实测

### 16.1 1.0.54 构建与 Release（最终重建版）

- 源码版本：`apps/desktop/package.json` → **1.0.54**；最终安装版 `runtime/client.js` SHA-256 前缀 **`E5CE437ABE00BAFA`**（= 根 `client.js`）；
  `runtime/yuanxi/.../provider.js` `0A95A8438CE5EB28…`；`runtime/yuanxi/yuanxi_service/unified.py` `BF8DFD5C8AA41AE3…`；
  `updater.cjs` `7830E8B72FC05F0F…`（与 1.0.53 相同，clearCache 保留）。
- 最终重建：`apps/desktop/dist-installer/D-01-Cockpit-Setup-1.0.54.exe` mtime 02:15:57；blockmap、`latest.yml` 02:16:01
  （`build.mjs` 后 `make-installer.mjs`）。**交付 / Release 资产（最终重建版）**：

| 资产 | 大小 | SHA-256 |
| --- | --- | --- |
| `D-01-Cockpit-Setup-1.0.54.exe` | 115,406,677 | `BA730C949F4BE1FD5318A623E574FC7ADB203DA57B3F84475C6A2086A7DD9FDC` |
| `D-01-Cockpit-Setup-1.0.54.exe.blockmap` | 121,327 | `374D144E82337EF9EFBEE668951208458619F56B99BE7DE79EB7120987A3BDBB` |
| `latest.yml` | 356 | `FA0401D89E4CAC97F5ED2ED35E016AE20816C36B465655307E8B54E2709B24B0` |

  `latest.yml`：`version: 1.0.54`、`path: D-01-Cockpit-Setup-1.0.54.exe`、`size: 115406677`、
  `sha512: wFafHLhtol2e6ty7g+VreaDNLZKIJ7R5uwVtHPxSoYVmWFyd2o6ez3SXoAM0wntp9jq7dCINmNO7b4JFTT26Fg==`、
  `releaseDate: '2026-12-17T18:16:01.489Z'`。本地 `dist-installer`、Release、桌面/Downloads 三处一致。
- **第一次构建（仅用于 1.0.53→1.0.54 更新实测，不再交付）**：exe 115,406,574 字节、SHA-256
  `24F9D7857A4291624D346273FBB073555E92994D2BF6CDA0BE36CF888F7DB509`；blockmap 121,328；`latest.yml` sha512
  `UUK65vDR…`、releaseDate `2026-12-17T18:11:30.562Z`。实测成功后发现 CPU 模式下统一模型卡「设备」仍显示训练设备
  `GPU · CUDA`（与 CPU 提示矛盾）；lead 修 UI（运行设备优先取 `/health.device`，训练设备移 tooltip）后重建并替换
  Release 三资产（Release `updated_at=2026-12-17T18:16:40Z`）。同版本新二进制不触发自动更新，最终版经**静默重装**交付（§16.4）。
- Release：`v1.0.54` — https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.54 ；`published_at=2026-12-17T18:12:12Z`；
  `updated_at=2026-12-17T18:16:40Z`；API `releases/latest` = `v1.0.54`；非 draft/prerelease。资产 = 上面 3 个最终资产 +
  `RELEASING.md`（16,168 字节）、`RUNTIME-COMPATIBILITY.md`（19,229 字节）、`RELEASE-NOTES-v1.0.54.md`（8,308 字节）。
- 旧 `v1.0.53` Release 保留可下载（不再 latest）；本地 `dist-installer` 同时保留 1.0.52/1.0.53/1.0.54 安装包。
- **Demo 配置**：更新实测时默认状态根 `config.json` 仍是 1.0.53 的旧字段（`engine:'unified'`、无 `autoFallback`/`fallbackEngine`、
  `timeframe:'4h'`、`enabled:true`，mtime 01:23:30）；1.0.54 读入归一化为 `yuanshi`、默认 `autoFallback:true`/`fallbackEngine:'rules'`
  （§16.2）。随后 lead 在 CPU/rules/fallback 测试中把配置写成 `engine:'yuanshi'`、`autoFallback:true`、`fallbackEngine:'rules'`
  （mtime 02:17:46），测试结束恢复为同一组值（当前配置：`engine=yuanshi`、`autoFallback=true`、`fallbackEngine=rules`、`enabled=true`）。
- **安装包放置**：最终版已放桌面 `C:\Users\peng\Desktop\D-01-Cockpit-Setup-1.0.54.exe` 与 Downloads
  `C:\Users\peng\Downloads\D-01-Cockpit-Setup-1.0.54.exe`（各 115,406,677 字节，SHA-256 `BA730C94…`）；桌面/Downloads 的旧
  1.0.53 安装包已移除。

### 16.2 1.0.53 → 1.0.54 实测（用初版 1.0.54；最终重建版见 §16.4）

- 前置：已装 1.0.53（最终版，`updater.cjs` `7830E8B7…`；PID 26404，CDP 9222，默认状态根）；更新前 `/health`
  `device=cuda`、`unified_active=3`；pill `v1.0.53 · 已是最新`（自身 up-to-date）。源码/Release `v1.0.54` 已是 GitHub latest
  （当时 Release 资产是初版 1.0.54：exe 115,406,574 / `24F9D785…`）。
- 点击 pill（`up-to-date → check`，触发 `clearCache`）→ `checking` → 18:12:35.427 `Found version 1.0.54` → `available`；
  pill `发现新版本 v1.0.54 · 点击更新`；02:12:35 截 `docs/demo/08-update-1.0.54-available.png`
  （此时仍是 1.0.53 的旧界面，可见 `引擎 unified`，正好作命名前后对照）。

| 时间（2026-12-18，+08） | 事件（UTC 见 `app-update.log`） |
| --- | --- |
| 02:12:33.48 | 点 pill（up-to-date）→ `checking`；`proxy http://127.0.0.1:7890`；clearCache |
| 02:12:35.43 | `Found version 1.0.54 (url: D-01-Cockpit-Setup-1.0.54.exe)` → `available`；02:12:35 截图 08 |
| 02:12:38.35 | 点击 → `Downloading update from D-01-Cockpit-Setup-1.0.54.exe`；`Cached update sha512 checksum doesn't match the latest available update`（本地缓存旧 installer 与新版不符）→ 重新下载 |
| 02:12:38.36–45.52 | 先尝试差分：取 v1.0.53/v1.0.54 的 blockmap，`34 changed blocks`，预计只需 ~694 KB（1%）；18:12:45.518 `warn sha512 checksum mismatch after differential download`（本地缓存旧 installer 与旧 blockmap 不同步，因 1.0.53 Release 资产曾被同版本替换）→ `Cannot download differentially, fallback to full download` |
| 02:12:46.81–53.47 | 自动回退**整包下载**：进度 11→24→29→42→56→69→88→100%；`New version 1.0.54 has been downloaded to ...\pending\D-01-Cockpit-Setup-1.0.54.exe`；02:12:53.476 `downloaded`（进度条先从 100% 回落到 0/11% 再走完，属差分回退正常现象） |
| 02:12:54.68 | 自动 `install()` → `installing`（`downloaded` 后约 1.2s） |
| 02:12:55.21 | `quitAndInstall(false,true)` → `Executing: ...\pending\D-01-Cockpit-Setup-1.0.54.exe with args: --updated,--force-run`；旧 1.0.53 退出、自有 YUANSHI 服务停止 |
| 02:13:04 | NSIS 完成并重启（新主进程 PID 19856，参数 `--updated`；安装约 9s） |
| 02:13:05.02 | `updater ready: current=1.0.54`；安装目录 `package.json`=1.0.54、exe FileVersion 1.0.54 |
| 02:13:07.42–09.06 | 自动找 Python（`C:\deepseek-harness\.venv\Scripts\python.exe`）→ spawn（home 默认根）→ `healthy after 1641 ms (device=cuda, active=ys-perps-0.2.0)`；`/health`：`device=cuda`、RTX 4060 Ti、home 默认根、`unified_active=3`、`unified_device=cuda`、`cuda_available=true` |
| 02:13:10.47 | 自动检查：`Update for version 1.0.54 is not available (latest version: 1.0.54, downgrade is disallowed)` → `up-to-date latest=1.0.54` |
| 02:13:24–28 | desktop-dev 关闭 PID 19856，以**干净环境**（无 `D01_STATE_DIR`/无进程级 `YUANSHI_PYTHON`/无代理 env，仅用户级 `YUANSHI_PYTHON`）重启用于截图：PID 27680，`--remote-debugging-port=9223`；18:13:31.618 服务 healthy（1649 ms）；18:13:32.961 自动检查 up-to-date |
| 02:13:42–57 | `54-after-update-1.0.54-main.png`（量化视图）；切元始 → 02:13:56 截 `09-updated-1.0.54.png`；滚到「运行与回退」→ 02:13:57 截 `10-updated-1.0.54-telemetry.png` |

- 验证（更新后，初版 1.0.54）：
  - 版本：安装目录 `resources/app/package.json`=**1.0.54**、exe FileVersion 1.0.54、`app.getVersion()`=1.0.54；
    `runtime/client.js`=`9198367D9FAA3ABF…`（初版；最终重建版为 `E5CE437A…`，§16.4）、`provider.js`=`0A95A8438CE5EB28…`、
    `updater.cjs`=`7830E8B72FC05F0F…`。
  - pill：`v1.0.54 · 已是最新`（`update-pill status-up-to-date`）。
  - 服务：`/health` `device=cuda`、`gpu_name=NVIDIA GeForce RTX 4060 Ti`、`torch_version=2.6.0+cu124`、
    `unified_active=3`、`unified_device=cuda`、home 默认根；`app-service.log` healthy 1641/1649 ms。
  - 元始页（`09`/`10` 截图 + innerText）：**`引擎 yuanshi`**、**`统一模型版本 ys-unified-20261217-171257`**、
    绿色 `GPU · CUDA 运行中`、8 周期表（4h/8h/12h 通过，3m/5m/15m/1h/24h 未过）、整体方向准确率 49.4% /
    val_net_mean +0.42 bp；**不再出现「引擎 unified」**（旧 1.0.53 是 `引擎 unified` + 统一模型版本 `ys-unified-…`；
    `08` 旧界面、`09` 新界面正好对照）。
  - 「运行与回退」（`10`）：运行引擎选中 `yuanshi · 统一模型（默认）`；模型不可用时 `rules · 回退到经典规则策略（默认）`；
    `模型不可用时自动回退` 已勾选；推理设备 `GPU · CUDA`；`保存运行设置` 按钮；`引擎 yuanshi 使用统一模型家族；版本前缀
    ys-unified-* 是模型家族/训练版本，不是引擎名…` 说明。`config.json` 未改（旧 `unified`、无 fallback 字段）而 UI 已正确归一化/采用默认值。
  - 状态保留：`纸面 · 待机 · 持仓 2`；当前预测 4 条（SOL 做多 +0.0908、BNB 做空 -0.0659、BTC/ETH 空仓，模型版本
    `ys-unified-20261217-171257`）；模型版本 3 条（`…171127` / `…171221` / active `…171257`）；
    `state\yuanxi\service\unified\` mtime 仍 01:44:23、`registry.json` 01:13:26 未变。
  - **启动瞬间提示**：干净重启后第一轮元始渲染（约 02:13:30，服务 8787 尚在启动）曾显示「当前没有可用模型信号，已自动回退到
    经典规则策略 · 原因：服务不可用」；18:13:45.07 第二轮 15s 轮询拿到 `/v1/models`、`/v1/unified/models` 后恢复
    「服务健康 / GPU · CUDA 运行中 / 引擎 yuanshi」。这是**首轮 status 早于服务就绪的瞬时快照**，不是更新失败（旧 1.0.53 同样
    15s 轮询，只是 1.0.54 新增回退 banner 使其更显眼）。截图前等 `/health` 就绪 + 15s，或点「立即刷新」。
- 截图与证据：
  - 仓库：`docs/demo/08-update-1.0.54-available.png`（1.0.53 界面 + 发现 v1.0.54）、`docs/demo/09-updated-1.0.54.png`
    （初版 1.0.54 元始页：`引擎 yuanshi` + 统一模型版本 + `GPU · CUDA 运行中` + 周期表）、
    `docs/demo/10-updated-1.0.54-telemetry.png`（运行与回退/推理设备/预测/模型版本）。`docs/demo/05..07` 为 1.0.53 实测，保留作历史
    （05/07 是旧 `引擎 unified` 界面）；`11..15` 为最终重建版实拍（§16.3/§16.4）。
  - 本机：`C:\deepseek-harness\demo\54-*.png/.txt`、`54-update-history.jsonl`、`54-app-update.log`、`54-app-service.log`；
    脚本/状态 `C:\deepseek-harness\desktop-demo-state\update-test-54\`。

### 16.3 CPU / 强制 CPU / 规则引擎 / 回退提示实拍（最终 1.0.54）

以下由 lead 用已安装的**最终 1.0.54** 实测并截图（`docs/demo/`）；`fallbackEngine=flat`、`autoFallback=false` 只有自动化测试
（UI 15/15、平台 113/113），未手工截图。

| 场景 | 操作 | 实测结果 | 截图 |
| --- | --- | --- | --- |
| 无 CUDA → 自动 CPU | `CUDA_VISIBLE_DEVICES=-1` + `YUANSHI_DEVICE=auto` 启动 | `/health`：`device=cpu`、`cuda_available=false`、`gpu` 空、`unified_active=3`；元始页提示「未检测到可用 NVIDIA CUDA，统一模型正在 CPU 运行」；统一模型卡设备显示 `CPU`、运行与回退推理设备 `CPU（无 CUDA）`；模型仍 `ys-unified-20261217-171257`、引擎 `yuanshi`；统一模型照常工作，仅更慢 | `docs/demo/11-cpu-no-cuda.png` |
| 强制 CPU（有 CUDA 但 `YUANSHI_DEVICE=cpu`） | 显卡可见、设 `YUANSHI_DEVICE=cpu` | `/health`：`device=cpu`、`cuda_available=true`；提示「检测到 CUDA，但当前被强制使用 CPU」；推理设备 `CPU（已强制）`；统一模型卡设备显示运行设备 `CPU`（训练设备在 tooltip `训练设备`） | `docs/demo/14-cpu-forced.png` |
| `engine=rules` 经典规则 | 元始页「运行与回退」选 `rules · 经典规则策略（不用模型）` 并保存（config `engine=rules`） | 提示「当前为经典规则策略引擎（yuanxi.engine=rules）」；不显示统一模型卡 / GPU 提示；不需要模型信号；随后切回 `yuanshi` 恢复正常 | `docs/demo/12-rules-engine.png` |
| 模型不可用 → 自动回退 rules | 停掉模型服务（8787） | 提示「当前没有可用模型信号，已自动回退到经典规则策略 · 原因：服务不可用」；模型恢复/重启应用后自动切回 `yuanshi` | `docs/demo/13-fallback-rules.png` |
| 恢复默认 GPU + yuanshi（最终版） | 恢复 `YUANSHI_DEVICE=auto` 并重启 | `/health`：`device=cuda`、`cuda_available=true`、`gpu=NVIDIA GeForce RTX 4060 Ti`、`unified_active=3`；pill `v1.0.54 · 已是最新`；`引擎 yuanshi`、`统一模型版本 ys-unified-20261217-171257`、`GPU · CUDA 运行中`；当前进程 PID 7836（02:18:45 起，CDP 9222）保持运行 | `docs/demo/15-gpu-yuanshi-final.png` |

- 别名兼容：升级后旧 `config.json` 的 `engine:'unified'` 首次渲染即显示 `引擎 yuanshi`（§16.2）；随后 lead 把 config 写成
  `engine:'yuanshi'` 再测 CPU/rules/fallback；测试结束恢复 `engine=yuanshi`、`autoFallback=true`、`fallbackEngine=rules`。
- 未手工验证：`fallbackEngine=flat`、`autoFallback=false` 的界面实拍（自动化测试覆盖）；真实无 NVIDIA 的 Windows 机器 / macOS 实机
  （CPU 路径用 `CUDA_VISIBLE_DEVICES=-1` 模拟验证）。

### 16.4 最终重建版（1.0.54）与静默重装

- **最终重建版资产**（Release `v1.0.54` 于 `2026-12-17T18:16:40Z` 替换；本地 `dist-installer`、Release、桌面/Downloads 一致）：
  exe 115,406,677 字节 / SHA-256 `BA730C949F4BE1FD5318A623E574FC7ADB203DA57B3F84475C6A2086A7DD9FDC`；blockmap 121,327 字节 /
  SHA-256 `374D144E82337EF9EFBEE668951208458619F56B99BE7DE79EB7120987A3BDBB`；`latest.yml` 356 字节 / SHA-256
  `FA0401D89E4CAC97F5ED2ED35E016AE20816C36B465655307E8B54E2709B24B0`（sha512 `wFafHLht…`、size 115406677、
  releaseDate `2026-12-17T18:16:01.489Z`）。初版 115,406,574 / `24F9D785…` 只用于 §16.2 更新实测，**不再交付**。
- **重建原因 / UI 修正**：初版在 CPU 模式下统一模型卡的「设备」仍显示模型训练设备 `GPU · CUDA`，与「未检测到 CUDA / CPU 运行」提示
  矛盾。最终版：**运行设备优先取 `/health.device`**（无 GPU → `CPU`），训练设备移到 tooltip `训练设备`；UI 测试 15/15。
  截图 `11`（CPU 无 CUDA，设备卡 `CPU`）、`14`（强制 CPU，`CPU（已强制）`）、`15`（GPU，`GPU · CUDA`）为最终版实拍。
- **同版本不自动更新**：已装初版 1.0.54 的客户端看到 `latest=1.0.54` 为 `up-to-date`，不会下载同版本新二进制；lead 于 02:15:54
  对本机**静默重装**最终 1.0.54（`D-01-Cockpit-Setup-1.0.54.exe /S`，安装目录 mtime 02:15:54）。安装后：version=1.0.54、
  exe FileVersion 1.0.54、`runtime/client.js` SHA-256 前缀 **`E5CE437ABE00BAFA`**（= 根 `client.js`）、
  `provider.js` `0A95A8438CE5EB28…`、`updater.cjs` `7830E8B72FC05F0F…`。后续正式发版须递增版本号（§12.4）。
- **最终版验证**：当前实例 **PID 7836**（02:18:45 起，CDP 9222，默认状态根，GPU；保持运行），`/health` `device=cuda`、
  `cuda_available=true`、`gpu=NVIDIA GeForce RTX 4060 Ti`、`home=C:\Users\peng\.dsh\d01-quant\state\yuanxi\service`、
  `unified_active=3`；pill `v1.0.54 · 已是最新`；元始页 `引擎 yuanshi` + `统一模型版本 ys-unified-20261217-171257` +
  `GPU · CUDA 运行中`（`15-gpu-yuanshi-final.png`）；配置 `engine=yuanshi`、`autoFallback=true`、`fallbackEngine=rules`、
  `enabled=true`。
