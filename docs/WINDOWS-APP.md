# D-01 Cockpit Windows 桌面应用：适配、自动服务与打包

Windows x64 便携包把现有的 macOS Electron 封装（[`apps/desktop`](../apps/desktop)）扩展到 Windows：
同一个 Host、同一个前端、同一套状态库，只增加 Windows 窗口 chrome、`runtime/yuanxi` 运行时副本、
YUANSHI 模型服务的自动启动/复用，以及 `electron-packager` 打包脚本。macOS 的 DMG 流程保持不变。

- 应用版本：**1.0.51**（`apps/desktop/package.json`）；内置 D-01 Host：**3.8.4**（根 `package.json`）
- Electron：**38.8.6**（win32-x64）
- 产物：
  - `apps/desktop/dist/D-01 Cockpit-win32-x64/`（便携目录，含 `D-01 Cockpit.exe`）
  - `apps/desktop/dist/D-01 Cockpit-1.0.51-win32-x64.zip`（约 144 MB，解压即用）
  - `apps/desktop/dist/BUILD-INFO.json`（版本/时间/大小/Electron 来源）
- 最终构建：**2026-12-18 01:20（+08:00）**，`BUILD-INFO.json.builtAt=2026-12-17T17:20:17.280Z`；
  含定稿 UI（根 `client.js` 01:19:58，`8C21198F668B478D…`）、`unified.py` 01:15:11 与 `httpserver.py` 01:17:48，核对见 5.5、实测见 7。
- 设计背景与 macOS 侧细节见 [`docs/DESKTOP-APP.md`](DESKTOP-APP.md)；YUANSHI 服务契约见
  [`docs/YUANSHI-INTEGRATION.md`](YUANSHI-INTEGRATION.md)、[`docs/YUANSHI-MULTI-TIMEFRAME.md`](YUANSHI-MULTI-TIMEFRAME.md)。

本次没有改业务模型、`packages/`、根 `client.js`、`tests/`、`yuanxi_service/` 或 `docs/YUANSHI-*`；
Windows 侧改动只在 `apps/desktop/` 与本文件。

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
4. PATH 上的 `py -3`、`python`。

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

- **未签名、无安装器/自动更新**：交付物是便携目录 + zip；不写注册表、不需要管理员权限。SmartScreen 可能提示。
- **不内嵌 Python/torch**：目标机器需要可用的 Python + torch + numpy（CUDA 版才有 GPU）。本机通过 venv 自动发现或
  `YUANSHI_PYTHON` 使用；换机部署需先照 `requirements-gpu.txt` 准备环境。这是当前包体积可控的前提。
- **`runtime/yuanxi` 是构建时快照**：`yuanxi_service`/`perps`/`quant`/`core`/`artifacts/perps` 改动后必须重建；
  当前最终包为 01:20:17 重建版（含 UI `client.js` 01:19:58、`httpserver.py` 01:17:48、`unified.py` 01:15:11）；
  若此后服务端或 UI 运行代码再变，旧的 dist 不会自动更新，必须重跑 `build.mjs` + 打包。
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
- `apps/desktop/electron/preload.cjs`：最小 contextBridge（平台、主题）
- `apps/desktop/shell/main.jsx`、`shell/style.css`：`platform-win` 与标题栏适配
- `apps/desktop/build.mjs`：shell 构建 + `runtime/` 与 `runtime/yuanxi/` 复制
- `apps/desktop/server/server.mjs`：退出时关闭 keep-alive 连接
- `apps/desktop/scripts/make-win.mjs`：Windows 打包 + zip + `BUILD-INFO.json`
- `apps/desktop/scripts/make-win-icon.py`、`build/icon.ico`：Windows 图标
- `apps/desktop/WINDOWS-README.txt`：随 zip 的中文启动说明
- `apps/desktop/package.json`：`build:win` / `package:win`
