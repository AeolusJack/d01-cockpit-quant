> **已被 1.0.104 取代（全自动经验进化 + LLM token 窗口/预算 + 无用经验/旧备份清理）**

# D-01 Cockpit v1.0.103 — 修复「自动调试后出现两个量化窗口、一个只读要求接管写入」

2026-12-20 · Windows x64 · **1.0.103 取代 1.0.102**。两个量化窗口不是 DSH 另一个 D-01，也不是状态库坏了：**经典稳健性审计子进程从 Electron 主进程启动时没带 `ELECTRON_RUN_AS_NODE=1`，把 `D-01 Cockpit.exe` 当 GUI 又启动了一遍**，形成第二个只读窗口；它显示「接管写入 / 请求 DSH 内的 D-01 释放写锁」（文案还是硬编码 DSH，误导）。已修：审计改为无窗口 Node 子进程；桌面应用加单实例锁（重复启动只聚焦已有窗口）；接管文案改为「另一个 D-01 实例」。现在只剩一个窗口。

## 1. 两个窗口是怎么来的（实测证据）

- 15:38:53Z 左右出现两个 `D-01 Cockpit` 主窗口：
  - writer：`50268`（`--remote-debugging-port=9376`，持有 `runtime.lock`）；
  - 只读窗口：`43264`，**父进程正是 50268**，命令行是
    `D-01 Cockpit.exe resources\app\runtime\scripts\audit-classic-robustness.mjs --candidate cand_a83dbf491d542e3d2f511... --windows 12 ...`
    且它还有自己的 GPU/renderer/utility 子进程 50360/50828/37908 —— 它确实是一个完整 GUI 窗口，不是审计进程。
  - 15:41:31Z 又出现一个同类窗口 `12736`（`audit-classic-robustness.mjs --candidate cand_b3a8dd2947c2ffcb03d56e84...`）。
- 根因在 `packages/d01-quant/quant/classic-evolve.js` 的 `auditCandidateRobustness()`：
  ```js
  const env = { ...process.env }
  await execFileAsync(process.execPath, [AUDIT_SCRIPT, ...], { env })
  ```
  该函数在**桌面应用主进程**（窗口 50268）里被 self-evolve/classic-evolve 调度器调用；`process.execPath` 是 `D-01 Cockpit.exe`，而 app 进程环境里没有 `ELECTRON_RUN_AS_NODE=1`（该变量只存在于 worker/终端子进程）。于是 Electron 用审计脚本当入口**又开了一个应用窗口**，同一 userData、同一状态目录；它拿不到 `runtime.lock`，就显示只读 + 「接管写入」，tooltip 硬编码「请求 DSH 内的 D-01 释放写锁」——看起来像 DSH 和桌面 D-01 两个量化在抢锁。
- 这也解释了上一轮 423：同一时间 writer/只读窗口交替，只读 host 的 `/evolution/self` 当时又不在只读白名单。1.0.102 修了只读白名单与 live loop profile；**本版修掉真正制造第二窗口的审计启动 bug**。

## 2. 修复

1. **审计子进程无窗口**：`classic-evolve.js` 的 `env` 强制 `ELECTRON_RUN_AS_NODE: '1'`；审计脚本作为 Node 子进程运行，不再创建 BrowserWindow。
2. **单实例锁**：`apps/desktop/electron/main.cjs` 加 `app.requestSingleInstanceLock()`：
   - 重复启动桌面 D-01 时，新进程立即退出，并把已有窗口 `restore/show/focus`；不会再出现第二个只读桌面窗口；
   - 故意做只读/接管演示时可设 `D01_ALLOW_MULTI_INSTANCE=1` 绕过（同一 userData）；正常使用不需要；
   - DSH 若作为独立 host 运行，仍按单写者锁只读/接管，互不影响。
3. **文案纠正**：`apps/desktop/shell/main.jsx` 的接管提示从「请求 DSH 内的 D-01 释放写锁」改为「请求另一个 D-01 实例释放写锁」；`index.js` takeover 错误从「DSH 内 D-01 正在运行」改为「另一个 D-01 实例正在运行；请先停止该实例的量化/退出它，再点接管写入」。
4. 回归断言（`tests/robustness-and-model-eval.test.mjs`）：审计 env 含 `ELECTRON_RUN_AS_NODE: '1'`；`main.cjs` 含单实例锁与 `D01_ALLOW_MULTI_INSTANCE`；shell 文案不再硬编码 DSH。

## 3. 修复后实测（1.0.103）

- 安装 1.0.103 后重新启动：只有 **一个** `D-01 Cockpit` 主窗口（writer 37864，CDP 9381 供验证）；`runtime.lock` held pid **37864**；worker 48416；live loop 43240（python 21452）。
- 审计无窗口验证：1.0.103 下观察到 `audit-classic-robustness.mjs` 子进程（parent 36760）运行并正常退出，**没有 renderer/GPU 子进程、没有新窗口**；期间主窗口始终只有 1 个。
- 单实例验证：再启动一次 `D-01 Cockpit.exe`（pid 41572），7 秒内 `exited=True`；主窗口仍只有 **37864**；锁仍为 37864；没有新窗口、没有接管提示。
- 当前状态：`/d01/api/health` ok、session running、tickError null；`/evolution/self` 200；`/yuanxi/one/status` running=true pid=48416、rounds 51、active r34、lastError null；`/yuanxi/status` engine=macro、timeframe=12h、profile=12h|1、profiles 4 个、loopRunning=true、validSignals=70、error 消失；live status：profiles/profileKeys/slots 4 个、forecasts **688**、highConf 238、lastError null；deploy profiles 4 个；ONE 下轮训练约 16:19。
- 全量 JS：**756 tests / 755 pass / 1 skipped（Windows 无 symlink 权限）/ 0 fail**；Python 未改（1.0.102 的 12 项已通过）。

## 4. 资产 / 提交

- exe **116,286,834** / SHA-256 `9520231BF6AF506AD23EFA8725C629E68E84305B4803804172EA8099950B4421`；blockmap 122,039 / `17F2956E41F858D6BBADD8A2686B07571BF28ED206DC032F694AC2597AB076F8`；latest `2CA6E0E7B88FE4B08FA8848E0CF748ACA70FCD8F82FE435F70318267EB261231`；sha512 `WIrWJ7Pujqt5ttBBcOJ2Mt5nEsDHcOU761Ls03kKb1BhR4QJkaIlAdzyPzcarMBr8VpdxkiaGS1ZloOAL6invw==`；releaseDate `2026-12-20T07:42:31.203Z`；桌面/下载 1.0.103。
- 说明：单实例锁只约束**同一 userData 下的桌面窗口**；如果你确实要同时开两个独立 D-01（例如只读/接管演示），用 `D01_ALLOW_MULTI_INSTANCE=1` 启动第二个，且建议配独立 `D01_STATE_DIR`。正常使用：一个窗口。
- 当前只有一个量化窗口；之前多出来的那个是审计脚本误开的窗口，已在安装/重启时清掉，不是 DSH 里的第二个 D-01。
