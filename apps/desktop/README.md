# D-01 Cockpit for macOS

D-01 的 macOS 独立应用。它复用 DSH 插件的同一套 Host 与前端，只额外提供
Electron 窗口、DeepSeek 风格外壳和本地 HTTP 桥接，不维护第二套交易逻辑。

- 应用版本：**1.0.6**
- 插件版本：**3.4.5**（根 `package.json`）
- 平台：macOS 12+，Intel + Apple Silicon 通用
- 状态目录：`~/.dsh/d01-quant/state`（与 DSH 插件共享）

核心交易逻辑见 [`docs/CORE-DESIGN.md`](../../docs/CORE-DESIGN.md)；
完整设计、启动链路、安全边界、打包流水线和验证清单见
[`docs/DESKTOP-APP.md`](../../docs/DESKTOP-APP.md)。

> **Windows 安装版（当前推荐，1.0.53）**：`node scripts/make-installer.mjs` 通过 electron-builder
> 产出 `dist-installer/D-01-Cockpit-Setup-1.0.53.exe`（约 110MB，per-user 安装、桌面/开始菜单快捷方式）
> 与 `latest.yml`；应用标题栏右上角的更新 pill 通过 electron-updater 检查 GitHub 最新 Release，点击后
> 下载并自动重启安装，保留状态目录里的模型/缓存/纸面账本。安装包在本机桌面与「下载」，Release 为
> [v1.0.53](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.53)。
>
> **Windows 便携包（历史 1.0.51）**：`node scripts/make-win.mjs` 产出 `dist/D-01 Cockpit-win32-x64/` 与
> `dist/D-01 Cockpit-1.0.51-win32-x64.zip`，不支持应用内更新；不要用 1.0.53 源码重建便携包。
>
> 应用启动后会探测并自动启动 YUANSHI 模型服务（默认 `127.0.0.1:8787`，`--no-auto-train`，退出时只结束
> 自己启动的进程）。Windows 适配、Python 要求、安装/更新/发布、演示启动与故障排查见
> [`docs/WINDOWS-APP.md`](../../docs/WINDOWS-APP.md)。从 DSH 终端启动便携包请用包内 `D-01 Cockpit.cmd`。

## 架构

```
Electron main
  └─ 127.0.0.1 随机端口 HTTP host
       ├─ fake ctx (effect/logger/get/webServer)
       ├─ market-radar.apply(ctx)   # /market-radar/api/*
       └─ d01-quant.apply(ctx)      # /d01/api/*
  └─ BrowserWindow
       └─ shell/index.html
            ├─ DeepSeek 风格标题栏
            ├─ ModuleLoader 捕获根 client.js
            └─ plugin.main (Cockpit)
```

- `server/server.mjs`：给 DSH Host 一个最小 `ctx`，路由契约与 DSH 内完全一致；
- `shell/`：React 外壳，负责窗口 chrome 和挂载插件；
- `electron/main.cjs`：窗口、本地 server 生命周期、外链处理；
- `build.mjs`：esbuild 打包 shell，并把 Host、`client.js`、`market-radar` 复制进 `runtime/`。

## 开发

```bash
cd apps/desktop
npm install
npm run start
```

`start` 会先构建 shell，再用 `env -u ELECTRON_RUN_AS_NODE` 启动 Electron。
DSH 终端可能继承 `ELECTRON_RUN_AS_NODE=1`，不清掉会“进程在、没有窗口”。

## 打包

```bash
npm run package     # universal .app
npm run dmg         # universal .app + DMG + 安装说明
```

- 使用 `electron-zip/` 下的本地 Electron 38.7.2，不在打包时访问 GitHub；
- bundle id：`com.d01.cockpit`；
- ad-hoc 签名，不公证；
- DMG 输出到 `apps/desktop/dist/`，安装说明包含只读锁和 502 排查。

Windows（在仓库根已有 `Project-YUANSHI` 同级目录时）：

```powershell
# node 不在 PATH 时用绝对路径；脚本会先 build.mjs，再 electron-packager + zip
& 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe' scripts\make-win.mjs
```

输出 `dist/D-01 Cockpit-win32-x64/`（含 `D-01 Cockpit.exe`、`D-01 Cockpit.cmd`）与
`dist/D-01 Cockpit-1.0.51-win32-x64.zip`；详见 [`docs/WINDOWS-APP.md`](../../docs/WINDOWS-APP.md)。

## 状态与只读锁

DSH 插件和桌面应用共用 `~/.dsh/d01-quant/state`。D-01 有单写者锁：

- DSH 内的 D-01 正在跑时，桌面应用只读（标题栏会显示“只读 · 另一实例运行中”）；
- 要交易，先停用/退出 DSH 内的 D-01，再启动桌面应用；
- 反过来也一样，避免两个进程同时写纸面账本。

## 默认视图

应用首次启动默认进入全宽 `量化`，顶部仍保留
`驾驶舱 / 行情 / 量化 / 研究 / 智能体`。`行情` 依赖
`/market-radar/api/*`，因此 Host 必须先挂 `market-radar` 再挂 `d01-quant`。

## 目录

- `server/server.mjs` — 独立 HTTP Host
- `shell/` — DeepSeek 风格窗口与 React 挂载
- `electron/main.cjs` — 窗口与 server 生命周期
- `build.mjs` — shell 构建与 runtime 复制
- `scripts/make-dmg.sh` — universal app + DMG
- `build/icon.icns` — 米白底 + 深墨 D1 图标

## 云数据

应用内 `设置 → 数据与云` 可把经验/笔记/训练/模拟账本导出到独立 private Git 仓库，按 `snapshots/YYYY-MM/` 月度归档；不包含 API Key。换机恢复见仓库根目录 `docs/CLOUD-DATA.md` 和 `scripts/restore-data.mjs`。

## 数据目录与外接盘

状态目录默认是 `~/.dsh/d01-quant/state`，也可以用环境变量改到外接盘：

```bash
export D01_STATE_DIR="/Volumes/你的U盘/d01-quant"
```

退出应用后，把整个 `~/.dsh/d01-quant` 目录移到外接盘，再设置上面的环境变量启动即可。应用启动时会以 `D01_STATE_DIR` 作为根目录，不会把大库复制回内置盘。

大数据读取原则：

- `memory.db` 使用 WAL、`synchronous=NORMAL`、20MB page cache；统计结果有 30 秒缓存；
- 历史事件/审计按 SQL `LIMIT/OFFSET` 分页，不把 1GB+ 全表加载到页面；
- 全局汇总只读索引/计数，首屏不会扫描全部决策；
- 旧归档放在 `archive/`，迁移时整体移动，不参与实时查询；
- 不建议把 SQLite 文件放在网络共享盘；U 盘/移动 SSD 建议直接接本机 USB。


## 数据分层

- 热目录：`~/.dsh/d01-quant/state`（或 `D01_STATE_DIR`）；工作集上限 5 GB。
- 冷目录：`~/.dsh/d01-quant/cold`，可用 `D01_COLD_DIR` 指向外接盘；不限大小。
- 整理：设置 → 数据与云 → 整理热数据。原始事件进 `cold/events`，市场快照另抽 `cold/features`，`manifest.json` 校验通过后才删除热库行。
- 训练：设置 → 数据与云 → 导出训练集，或 `POST /d01/api/storage/training/export`。
