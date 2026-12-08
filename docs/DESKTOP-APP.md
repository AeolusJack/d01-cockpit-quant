# D-01 Cockpit 桌面应用：设计与打包方案

> 仓库：`AeolusJack/d01-cockpit-quant`（私有开发仓库）
> 版本：应用 1.0.6 / 插件 3.4.5  
> 目标平台：macOS 12+，Intel 与 Apple Silicon 通用  
> 代码位置：`apps/desktop/`

## 1. 目标

把 DSH 里的 D-01 插件封装成一个可以双击打开的独立 macOS 应用，同时满足三条硬约束：

1. **不重写业务**：直接复用 `packages/d01-quant/index.js`（Host 路由、引擎、记忆）和浏览器端 `client.js`，不维护第二套交易逻辑。
2. **不复制状态**：仍然读写 `~/.dsh/d01-quant/state`，DSH 插件和桌面应用看到的是同一份纸面账本、密钥和归档。
3. **保持 DeepSeek 风格**：窗口、标题栏、配色和图标参考 DeepSeek Harness，而不是做成另一个 Electron 后台。

非目标：Windows/Linux 安装包、自动更新、App Store、公证、独立账号体系。

## 2. 总体结构

```
Electron main
  └─ 随机端口 127.0.0.1 HTTP host (server/server.mjs)
       ├─ fake ctx: effect / logger / get / webServer.register
       ├─ market-radar.apply(ctx)       # /market-radar/api/*
       └─ d01-quant.apply(ctx)          # /d01/api/*
  └─ BrowserWindow
       └─ shell/index.html
            ├─ DeepSeek 风格标题栏（可拖拽区域）
            ├─ 捕获 /d01-client.js 的 ModuleLoader
            ├─ plugin.apply(fakeClientCtx)
            └─ 渲染 plugin.main（Cockpit 外壳）
```

关键点是 **Host 和 Client 都不改**。桌面应用只补两类东西：

- Host 侧：一个最小 `ctx`，让 DSH 插件以为自己还挂在 DSH 上；
- Client 侧：一个最小 `ModuleLoader`，让浏览器包以为自己还在 DSH Web GUI 里。

## 3. 启动链路

1. `electron/main.cjs` 在 `app.whenReady()` 后启动本地 HTTP server，端口传 `0`，由系统分配，只监听 `127.0.0.1`。
2. `server/server.mjs` 先挂 `market-radar`，再挂 `d01-quant`。顺序不能反：Cockpit 的 `行情` 页依赖 `/market-radar/api/*`，先挂量化会得到 404。
3. `BrowserWindow` 加载 `http://127.0.0.1:<port>/`，`titleBarStyle: hiddenInset`，窗口 1560×980，最小 1180×760。
4. `shell/main.jsx` 用 `ModuleLoader` 捕获根 `client.js` 的 `main` 插件，构造一个最小 client ctx，调用 `plugin.apply(ctx)`，渲染 `plugin.main`。
5. 默认把 `localStorage['d01-cockpit'].view` 设为 `quant`，进入全宽量化面板；顶部仍保留 `驾驶舱 / 行情 / 量化 / 研究 / 智能体`。

`ELECTRON_RUN_AS_NODE` 必须清掉：DSH 的终端会话可能继承这个变量，Electron 会以纯 Node 模式启动，表现为“进程在、没有窗口”。

## 4. 状态与单写者锁

DSH 插件和桌面应用共用：

```
~/.dsh/d01-quant/state/
  memory.db
  config.json
  runtime.lock
  archive/
```

`runtime-lock.js` 是单写者锁。DSH 里的 D-01 正在跑时再打开桌面应用，应用会进入 **read-only**：

- 页面标题栏显示“只读 · 另一实例运行中”；
- 不写纸面账本，不启动新的一轮；
- 行情、经验云、历史仍可看。

正确用法：先在 DSH 里停用/退出 D-01，再启动桌面应用；或反过来。这样避免两个进程同时写同一本账。

## 5. 构建与打包

### 5.1 构建浏览器壳

```bash
cd apps/desktop
npm install
node build.mjs
```

`build.mjs` 做三件事：

1. esbuild 打包 `shell/main.jsx` + React 18 → `shell/dist/bundle.js|css`；
2. 复制根 `client.js` → `runtime/client.js`；
3. 复制 `packages/d01-quant` 与 `packages/market-radar` → `runtime/packages/`。

复制而不是软链，保证 `.app` 拷到别的 Mac 上仍然自包含。

### 5.2 打包 .app

```bash
npm run package     # universal (x64 + arm64)
npm run dmg         # universal .app + 安装说明 + Applications 快捷方式
```

产物：

```
dist/D-01 Cockpit-darwin-universal/D-01 Cockpit.app
dist/D-01 Cockpit-<version>-universal.dmg
```

- Electron 38.7.2，使用 `electron-zip/` 下的本地 zip，打包时不访问 GitHub；
- bundle id：`com.d01.cockpit`；
- 图标：`build/icon.icns`，米白底 + 深墨 D1，透明圆角；
- 签名：`codesign --force --deep --sign -`，ad-hoc，不公证；
- 安装：把 `.app` 拖进 `/Applications`，首次右键“打开”绕过 Gatekeeper。

### 5.3 安装包内容

DMG 里只有：

- `D-01 Cockpit.app`
- `Applications` 软链
- `安装说明.txt`（只读锁、Gatekeeper、502 排查）

## 6. 安全边界

- HTTP host 只绑定 `127.0.0.1`，随机端口，不监听局域网；
- `contextIsolation: true`、`nodeIntegration: false`；
- 外部链接交给系统浏览器，`127.0.0.1` 链接留在应用内；
- 交易密钥仍由 `~/.dsh/d01-quant/state/config.json` 管理，不进入 app bundle；
- 应用不做账户登录，不向第三方上传状态；
- 上游行情 502 只影响数据展示，不影响本地账本。

## 7. 版本与发版

应用版本和插件版本独立：

- 插件：根 `package.json`，当前 `3.4.5`；
- 应用：`apps/desktop/package.json`，当前 `1.0.6`。

发版步骤：

```bash
cd apps/desktop
npm version patch --no-git-tag-version
npm run dmg
```

然后把 DMG 放到 `~/Downloads`，提交 `apps/desktop/package.json` 与源码。不要把 `dist/`、`node_modules/`、`runtime/`、`electron-zip/` 提交进仓库。

## 8. 已知限制

- 只支持 macOS；Windows/Linux 未做安装包；
- 未公证，首次打开需要右键“打开”；
- 没有自动更新，升级要重新下载/打包；
- DSH 内 D-01 运行时，桌面应用只读（设计如此）；
- 行情/合约/预测上游被网络阻断时会 502；应用会优先返回本机 last-good 缓存并标 stale；
- 打包体积约 217 MB（Electron + 双架构）。

## 9. 验证清单

- [ ] `npm run build:web` / `node build.mjs` 通过；
- [ ] `npm run package` 生成 universal `.app`；
- [ ] 双击能开窗，标题栏可拖拽，红黄绿可用；
- [ ] `驾驶舱 / 行情 / 量化 / 研究 / 智能体` 可切换；
- [ ] `/market-radar/api/cn|crypto` 返回 200；
- [ ] `/d01/api/health` 返回 200；
- [ ] 停掉 DSH 内 D-01 后，桌面应用能启动新一轮（非只读）；
- [ ] 退出应用后 `runtime.lock` 释放；
- [ ] DMG 挂载后包含 `.app`、`Applications`、安装说明。
