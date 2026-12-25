# 发版手册

> 面向维护者。当前桌面安装版是 **1.0.58**（2026-12-18 发布，latest）；1.0.57、1.0.56、1.0.55、1.0.54、1.0.53 的安装包与更新说明保留作对照。1.0.58 的构建数字、实测、全量模型 v2 与手动部署/回退说明见 `docs/RELEASE-NOTES-v1.0.58.md` 与 [GitHub Release v1.0.58](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.58)；`1.0.57` 见 [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)，`1.0.56` 见 [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)，`1.0.55` 见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)，`1.0.54` 见 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)。
> 桌面安装、更新状态机、代理、Release 资产实测细节见 [WINDOWS-APP.md](WINDOWS-APP.md) 第 11–14 节；运行环境与回退说明见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。

## 1. 版本和名字

这里有三套东西，版本号不要混。

| 对象 | 在哪里 | 例子 | 说明 |
| --- | --- | --- | --- |
| 桌面应用 | `apps/desktop/package.json` 的 `version` | `1.0.53` → `1.0.54` | 决定安装包名、更新比较、`app.getVersion()` |
| 模型/服务 | 仓库代码与模型注册表 | `ys-unified-20261217-171257` | 版本前缀仍为 `ys-unified-`；训练产出新版本时只更新注册表和 active map，不改桌面版本号 |
| 引擎名 | `config.json` 的 `yuanxi.engine` | `yuanshi`、`mtf`、`ys`、`rules` | `yuanshi` 是统一模型引擎名（旧值 `unified` 仍可读，归一化为 `yuanshi`）；`mtf`/`ys` 是旧模型；`rules` 是经典规则策略 |

- 引擎叫 `yuanshi`、模型版本叫 `ys-unified-*`，这是两个命名空间：前者是运行入口，后者是训练产物。不要为了统一名字去改版本前缀或历史模型文件；旧注册表里已有 `ys-unified-20261217-171257` 等版本。
- 模型版本与桌面版本各自递增。桌面升到 1.0.54 不需要重新训练模型；重训出新的 `ys-unified-*` 也不需要发桌面版。
- 旧 1.0.51 是便携包（`apps/desktop/dist/D-01 Cockpit-win32-x64/`、`D01 Cockpit-1.0.51-win32-x64.zip`，约 144 MiB），没有 `app-update.yml`，不参与应用内更新。它继续留在 `dist/` 里供手动下载；不要把它改名成 Setup 或上传到新 Release。
- 安装版文件在 `apps/desktop/dist-installer/`：`D-01-Cockpit-Setup-<version>.exe`、`D-01-Cockpit-Setup-<version>.exe.blockmap`、`latest.yml`。文件名里没有空格，`artifactName` 在 `package.json` 的 `build.win.artifactName` 固定为 `D-01-Cockpit-Setup-${version}.${ext}`。

## 2. 一次发版要做的事

以下命令以仓库根目录和 `apps/desktop` 为准；Node 不在 PATH 时把 `node` 换成完整路径（如 DSH 自带运行时）。

1. **确认范围**：这次只改了哪些东西。UI 改动要先重建 `client.js`；`packages/`、`yuanxi_service/`、`apps/desktop/shell/` 有改动时 `runtime/` 要重新生成；只改文档或发布说明则不需要重建安装包。
2. **跑测试**：至少跑与改动相关的测试；模型/服务改动跑 Python 测试；平台改动跑 Node 测试。把测试数和结果记到 Release 说明里（写日期和命令，不写未跑过的）。
3. **改版本号**：把 `apps/desktop/package.json` 的 `version` 改成新的 semver，例如 `1.0.54`。必须是新版本号；同一版本号重发不同二进制，已安装客户端不会认为有新版本（electron-updater 只比较版本）。检查 `package-lock.json`/`pnpm-lock.yaml` 是否被 `pnpm install` 带着改版本；只提交合理的那部分。
4. **构建前确认 runtime**：
   ```powershell
   cd apps/desktop
   node build.mjs                              # 重建 shell 与 runtime/、runtime/yuanxi/
   # 如果 packages/cockpit/client.js 改过，先在仓库根执行 node scripts/bundle-client.mjs
   ```
   `make-installer.mjs` **不会**自动跑 `build.mjs`。忘了这一步，安装包里的 `runtime/yuanxi`、`client.js` 会是上一次的快照。`runtime/yuanxi` 里应有最新的 `yuanxi_service`、`perps`、`quant`、`core`、`artifacts/perps`。
5. **出安装包**：
   ```powershell
   cd apps/desktop
   node scripts/make-installer.mjs             # electron-builder NSIS x64 + latest.yml；--publish never
   ```
   产物在 `apps/desktop/dist-installer/`。`win-unpacked/`、`*.nsis.7z`、`builder-debug.yml` 是中间产物，不上传。首次构建会下载 electron-builder 的 NSIS/7zip 缓存；需要代理时脚本默认尝试 `http://127.0.0.1:7890`，可先设 `HTTPS_PROXY`。
6. **本地自检**：
   - `latest.yml` 的 `version`、`path`、`files[0].url`、`size`、`sha512` 与 exe 一致；`path`/`url` 必须等于 Release 里的资产名。
   - 计算 exe 的 SHA-256、`sha512` 与 `latest.yml` 中的 `sha512` 对照；记下文件大小。
   - 看 `win-unpacked/resources/app/package.json` 的 `version`、`win-unpacked/resources/app-update.yml` 的 `owner/repo/provider/releaseType`、`win-unpacked/resources/app/runtime/yuanxi/yuanxi_service/` 是否是最新源码。
   - 在干净目录解压/安装新包，确认标题栏版本、元始页、`/health` 正常；无 GPU 机器按 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md) 检查回退提示。
7. **先本地更新，再对外**：用上一版（1.0.58 时是 1.0.57）安装包启动应用，等自动检查或点标题栏更新 pill，走完下载→重启→新版本；核对版本、`app-update.log`、`/health`（`device`、`unified_active` 等）和状态根里的模型/账本是否保留。把版本号、时间线、下载/安装耗时记下来；这些是要写进 Release 说明的实测，不要编。
8. **建 GitHub Release**：tag `v<version>`（如 `v1.0.54`），**非 draft、非 prerelease**，上传且只上传三个资产：
   - `D-01-Cockpit-Setup-<version>.exe`
   - `D-01-Cockpit-Setup-<version>.exe.blockmap`
   - `latest.yml`

   三个文件名都不能带空格、括号或额外后缀。`latest.yml` 在 Release 资产里必须同名。上传后对照文件大小与 SHA-256；替换资产后重新核对，别只改本地文件。
9. **确认 latest 指向新版本**：
   ```powershell
   Invoke-RestMethod https://api.github.com/repos/AeolusJack/d01-cockpit-quant/releases/latest | Select-Object tag_name, draft, prerelease
   # 最终版必须包含 latest.yml，且其中的 version/path 指向新版本
   Invoke-WebRequest https://github.com/AeolusJack/d01-cockpit-quant/releases/latest -MaximumRedirection 0
   Invoke-WebRequest https://github.com/AeolusJack/d01-cockpit-quant/releases/download/v1.0.54/latest.yml
   ```
   `releases/latest` 是 GitHub 按“最新非 draft、非 prerelease”的 Release 计算的。如果旧 Release 还没被新 Release 盖过（例如新 Release 创建成了 draft），可以把上一个 Release 临时标成 prerelease，或确认新 Release 已是非 draft、非 prerelease；不要靠改 tag 名或只改本地文件。检查 `/releases/latest` 的 302 目标与 `tag_name`。
10. **更新说明与入口**：把 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)（下个版本用新文件）内容贴到 Release 描述；更新 README/README.en 的“当前安装版/版本号/更新方式”；需要时把新安装包放到桌面/下载目录。Release 说明里写具体改动、兼容性、已知限制和真实验证；不要写“保证盈利”“稳定收益”等。
11. **保留上一版**：上一版安装包、blockmap、`latest.yml` 留一份（Release 资产或本地归档）。客户端不支持降级，回滚做法是发一个版本号更高的修复版，或让用户手动卸载后装旧版安装包（手动装旧版不依赖更新通道）。状态目录不在升级时删除，模型/缓存/账本仍保留。

## 3. 发版前检查清单

- [ ] `apps/desktop/package.json` 的 `version` 已递增，且大于 GitHub 最新 Release。
- [ ] `node build.mjs` 在出包前跑过；`runtime/` 含最新 `client.js`、`packages/`、`yuanxi_service/`、`yuanxi_service/unified.py`（或当前服务代码）。
- [ ] 改动涉及 `packages/`、`yuanxi_service/` 时测试已跑，结果和日期已记录。
- [ ] `latest.yml` 里的 `version`、`path`、`url`、`size`、`sha512` 与 exe 一致。
- [ ] Release 资产只有 exe、exe.blockmap、latest.yml；文件名无空格、与 `latest.yml` 一致。
- [ ] Release 非 draft、非 prerelease；`/releases/latest` 和 `releases.atom` 都指向新 tag。
- [ ] 上一版安装包能通过标题栏更新 pill 升到新版；更新后状态根、模型、账本还在。
- [ ] `win-unpacked/resources/app-update.yml` 指向 `AeolusJack/d01-cockpit-quant`、`provider: github`、`releaseType: release`。
- [ ] `/health` 的 GPU/CPU 字段、无 GPU 提示、`engine=yuanshi` 与 `rules` 回退（若本版涉及）已验证，或明确列为未验证。
- [ ] 截图、`docs/demo/`、`README`、`CHANGELOG`、Release 说明与版本一致；1.0.53 的截图仍可保留，但文字不要写成 1.0.54 的截图。
- [ ] `dist-installer/` 与安装包不提交进 git（大文件只放 Release）；`node_modules/`、临时日志、`win-unpacked/` 不提交。
- [ ] Release 文案用日常说法：改了什么、怎么升级、兼容性、已知限制、验证结果；不堆形容词，不写收益保证。
- [ ] 上一版安装包/资产有留档，知道怎么手动重装。
- [ ] 通知需要的人：版本号、Release 链接、安装包位置、已知问题。

## 4. 更新源、缓存和本机代理

- 更新器只对 NSIS 安装版生效（`resources/app-update.yml` 存在）；便携目录和开发模式没有这个文件，状态是 `unsupported`，不显示更新 pill。1.0.51 便携包不会自更新。
- `electron-updater` 的 GitHub provider 读 `https://github.com/AeolusJack/d01-cockpit-quant/releases.atom` 和 `.../releases/latest`，再取 `releases/download/<tag>/latest.yml`，按 `path`/`files[].url` 下载 exe，校验 `sha512` 与 `size`。`.blockmap` 用来做差分下载；没有旧包时退化为整包下载。
- GitHub web 的 `/releases/latest` 302 在刚发布时会有缓存延迟（本次 1.0.53 实测约 1–2 分钟）。更新器在每次 check 前对 `electron-updater` session 调 `clearCache()`；但旧进程如果已经卡在旧 tag，仍可能读到旧 `latest.yml` 并在新 tag 下报 404。处理办法：等一会儿再点重试，或重启应用后再检查。
- 旧 1.0.52 的安装包没有 `clearCache()`（1.0.53 才加）；如果它卡在旧 tag，先关掉应用重开，或手动安装 1.0.53/1.0.54。
- 代理：更新器依次读 `D01_UPDATE_PROXY`、`HTTPS_PROXY`、`HTTP_PROXY`；都没有时自动探测本机 `127.0.0.1:7890` 是否在监听。只影响更新器的独立 session，不影响本地 127.0.0.1 Host 和模型服务。需要固定代理时设 `D01_UPDATE_PROXY=http://127.0.0.1:7890` 后重启应用。
- 未签名：安装包没有代码签名，SmartScreen 可能提示“Windows 已保护你的电脑”；按“更多信息 → 仍要运行”。`publisherName` 未配置时更新器靠 `latest.yml` 的 SHA-512 和文件大小校验下载，不进行发布者证书校验；不要把 `latest.yml` 或 Release 资产交给不可信来源。
- 不支持降级，也不支持同版本替换：客户端只比较版本号；要让已装用户拿到新二进制，必须发更高的版本号。手动重装旧版可以绕过更新器，但会丢失“应用内更新”的自洽性。
- 日志：`<状态根>\state\yuanxi\run\app-update.log`；下载缓存：`%LOCALAPPDATA%\d01-cockpit-desktop-updater\pending\`。排查前先看这两处。

## 5. 常见失败

| 现象 | 先看什么 | 处理 |
| --- | --- | --- |
| pill 报 `Cannot find latest.yml ... 404` | 日志里的 tag 是不是旧版本；Release 是不是 draft/prerelease；是否含 `latest.yml` | 确认新 Release 非 draft、非 prerelease 且为 latest；等 GitHub `/releases/latest` 缓存过期；重启应用后再点检查 |
| 新 Release 已发，但 latest 还指向旧版 | `api.github.com/.../releases/latest` 的 `tag_name` | 新 Release 必须非 draft、非 prerelease，且创建时间晚于旧 Release；必要时把旧 Release 标为 prerelease；不要只改 tag |
| 下载/检查超时或 `net::ERR_*` | `app-update.log` 是否有 `proxy ...`；本机代理是否在 7890 | 设 `D01_UPDATE_PROXY`（或 `HTTPS_PROXY`/`HTTP_PROXY`）后重启应用；确认能访问 `github.com/.../releases/download/` |
| 上传后更新器仍 404 或校验失败 | 资产名是否带空格/后缀；`latest.yml` 的 `path`/`files[].url` 是否与资产名逐字一致；`size`/`sha512` 是否对应当前 exe | 重新上传三个资产，更新/替换后重新核对；GitHub 上替换资产后要确认浏览器/接口拿到的是新文件 |
| 装了新包但版本号没变 | `resources/app/package.json`；安装是否被安全软件/占用打断 | 重装 Setup；若只是同版本重发，属于预期，等更高版本号；确认安装到 `%LOCALAPPDATA%\Programs\d01-cockpit-desktop\` |
| 下载完停在 downloaded 或没重启 | `app-update.log` 是否有 `quitAndInstall`/`--updated`；安全软件是否拦截 NSIS | 点 pill 的“重启安装”；允许安装程序；结束占用安装目录的旧进程后重试 |
| 更新后“服务未连接” | `app-service.log` 的 Python 查找与 `healthy` 行；8787 是否被旧进程占用 | 检查 `YUANSHI_PYTHON`、torch/numpy 是否可导入；退出旧服务后重启应用；必要时手动启动服务 |
| 更新后模型/持仓/账本不在 | 状态根是否变了（默认 `%USERPROFILE%\.dsh\d01-quant`，`D01_STATE_DIR` 是否只在旧 shell 里设置） | 固定自定义根请用用户级环境变量 `setx D01_STATE_DIR ...` 后重开应用；升级本身不删状态根 |
| 1.0.53 已在用，想发 1.0.54 | 1.0.54 是否大于 1.0.53；`latest.yml` 是否指向 1.0.54 | 按第 2 节走完构建、Release、latest 校验；在 1.0.53 上实测更新；不要把 1.0.53 的安装包重新上传到 1.0.54 的资产名 |

更多更新故障与日志样例见 [WINDOWS-APP.md](WINDOWS-APP.md) 第 14 节。

## 6. 发布说明与 CHANGELOG 怎么写

- 写事实：哪个版本、改了什么、影响谁、怎么升级、有哪些已知限制、实际验证过什么。三到六条足够。
- 用户能直接感知的放前面：安装/更新方式、命名与回退提示、无 GPU 行为、规则引擎。内部重构与文档变更放后面。
- 兼容性要写清：旧 `engine=unified` 别名、旧配置（`engine=ys` 出厂值）和旧模型版本如何处理；状态根是否保留；哪些旧页面/脚本行为不变。
- 已知限制照实写：未签名、不内嵌 Python/torch、macOS 没有 Windows 安装版、模型结果不保证盈利、15m/5m 仍未过门、GPU 只在已验证的显卡/驱动上测过。不要把“单次留出通过”写成“稳定有效”。
- 验证写日期、版本、机器、实际结果；没有实测的项目写成“未验证”，不要补想象值。
- CHANGELOG 顶部的条目按版本分开写（1.0.55、1.0.54、1.0.53 分开）；不要把新的改动塞进旧条目。Release 描述可以用 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md) 的结构，下个版本另建文件。
- 措辞尽量日常：不用“赋能”“闭环”“值得注意”“总而言之”等；少用感叹号和夸张形容词；不要每条都加粗。能直接说“修了什么、怎么配置”就不要绕。
- 发版相关文档放在 `docs/`：本手册、运行兼容性、当次 Release 说明；Release 描述里链到它们即可，不需要把整篇复制进 Release。

## 7. 发布记录

### 1.0.58（当前 latest）

- 交付安装包：`D-01-Cockpit-Setup-1.0.58.exe`，**115,531,955 字节**，SHA-256 `7F7289A0FF1BCF2F1A39F403A47AC75A3FA43C3FB14EC8320F038DF939B2DDC4`；blockmap 121,343 字节 / `27C398FA2F1453925C97474EBEF690F21230C43A4E1C959B3DC3994CB5ACA29B`；`latest.yml` 356 字节 / `44B0EB56774719AE9753C93DBD2DE736AF26C56B9EEDBF9C0E572764061A038D`、sha512 `isW6X2zmVX7fQYvnTBlOy5qHPmuHRhOf0C9xLTaZpzdcVPQFnWSnepFGn9G/Ts16mho59fsTSgGS3KXI5b2k2A==`、`size 115531955`、`releaseDate 2026-12-18T08:22:20.205Z`。Release `v1.0.58` 为 latest（非 draft、非 prerelease；当前仅三个安装资产，文档/截图/描述由 lead 补）；`v1.0.57` Release 保留；桌面/下载为最终 1.0.58（旧 1.0.57 从这两处移除）。
- **1.0.57 → 1.0.58 应用内更新（已实测）**：08:24:51 executing → 08:25:01 `updater ready: current=1.0.58`；安装 1.0.58；CDP 重启 PID 26588；`/health` cuda；7 天 loop/主纸面继续。
- 1.0.58 内容：全量模型 v2（341 维 / 440,354 参数 / 133 术数；base/no-cn/full 真实对照；65% 未达、full 非全面优）；当前 `engine=macro` 部署 full `ys-macro-20261218-081830`（阈值 .20618413）；模型版本区手动部署/回退（archived 行按钮；按 sidecar 切阈值；主引擎下一 tick、loop 下一边界生效；运行中 loop 不重启；full 需新 `live.py`，旧 loop 手动 stop/start）；新 run 08:25:39Z pid 42032（ends 12-25 08:25:39Z，nextTick 12:03:00Z）；warmup 历史回放（full 训练见过部分段，非干净未来样本外）656/176、eq 100,886.86（+0.89%）、acc 59.15%、hc 66.39%@36.74%（241）；主纸面 0 交易、08:00Z 首 8 条 live 全非高置信（highConf 0/traded 0，不是故障）；下一 12:00Z（本地 20:00）full 生效，是否开仓未知；实盘仍未启用（无密钥、paper）；设置加元始入口；行情/驾驶舱不再显示 v3.8.4；低置信/无 live/版本切换灰显；黄历边界 bug 修复。详见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md) 与 [YUANSHI-ALL.md](YUANSHI-ALL.md)。
- 验证（lead 口径，以最终测试/CI 为准）：macro Python 30/30；全量 Node 467/466 pass/1 fail（旧 Windows symlink 环境）；YUANSHI UI 32/32；macro-engine 10/10；macro-platform 15/15；scripts 6/6；quant-toolbar 2/2。截图 `docs/demo/23-macro-full-rollback.png`、`24-market-no-v384.png`、`25-cockpit-no-v384.png`（lead 随后落盘）。`WINDOWS-APP.md` 仍为 1.0.56 内容，未改（desktop-dev 负责）。

### 1.0.57（上一版）

- 交付安装包：`D-01-Cockpit-Setup-1.0.57.exe`，**115,505,805 字节**，SHA-256 `C4BA2B6C3B4F5F6DA45AFFC070F8C6458DEC4AE624A7A1F07725D3AB85850E8A`；blockmap 121,356 字节 / `EBABEA31BEF9BC58502A92CFDCD4510688D6D5E2C543BC77576A8E238728193D`；`latest.yml` 356 字节 / `0E1844B97729CC00256809BED072DDECECE6F040F218A4263826D1A5E79425FF`、sha512 `V1vgO5J8PzXKbsJgYPHgt0JNJtDKlbK6MXopGwcgqQI79JuWXorX7LddsPy19xtDSUg6JAVPW2+rRTmM39xCMQ==`、`size 115505805`、`releaseDate 2026-12-18T07:04:09.139Z`。Release `v1.0.57` 为 latest（非 draft、非 prerelease；当时已上传三个安装资产，文档/截图由 lead 补）；`v1.0.56` Release 保留。桌面/下载已放最终 1.0.57（旧 1.0.56 从这两处移除）。
- **1.0.56 → 1.0.57 应用内更新（已实测）**：07:05:30–07:05:41 下载 100% → 07:05:42 installing → 07:05:52 `updater ready: current=1.0.57`；新 PID 33504，随后 CDG 重启 38268；CUDA、`/health`、7 天 live 未中断。
- 1.0.57 内容：主引擎 `engine=macro` 接入（只吃 `source='live'` 高置信宏观 live 预测；warmup 不进主交易信号；覆盖 BTC/ETH/SOL/BNB）；模型版本区显示统一 3 个 + 宏观组（当时部署 `ys-macro-ft-20261218-064452`；baseline `191405`、历史 `ft-191516` archived；无统一 promote 按钮）；主 D-01 纸面已切 macro 并运行（`4h`、4 品种、`paper`、100,000、无仓无交易；goals 999/999/168h/99999；07:06:30Z→约 12-25 07:06Z；07:07:17 tick signals 0）；**实盘未启用**（无交易所密钥、paper、无真实下单；同一 `engine=macro` 实盘路径已接）；独立宏观模拟盘仍跑（pid 12580、ticks 48+、warmup 656/656/96、eq 99,691.57/−0.31%、acc 56.10%、hc 57.76%@17.68%/116）；下一 4h/8h 边界 08:00Z（本地 16:00，grace→约 08:03Z）；65% 未达、warmup 为历史回放、7 天最终未知。详见 [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md) 与 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)。
- 验证（lead 口径，以最终测试/CI 为准）：`yuanxi-macro-engine` 7/7、`yuanxi-ui` 27/27、`yuanxi-scripts` 6/6、`yuanxi-macro-platform` 12/12、key suite 68/68；全量 Node 约 455/454 pass/1 fail（旧 Windows symlink 环境用例）；macro Python 20/20；`client.js` bundle `--check` up to date。截图 `docs/demo/21-macro-main-engine-models.png`（宏观组/当时部署）、`22-macro-main-paper-running.png`。`WINDOWS-APP.md` 仍为 1.0.56 时期内容，本轮未改（desktop-dev 负责）。

### 1.0.56（上一版）

- 交付安装包：`D-01-Cockpit-Setup-1.0.56.exe`，**115,495,479 字节**，SHA-256 `6D219D5019B4CC8FDCC31E972AB5B4DAED14958067ABA4BEB59D2D78D33F9300`；blockmap 121,381 字节 / `39D29EE768E13526174B3EA6C7A19FC34AAF8FCDC771CC777662BACE1CFB9277`；`latest.yml` 356 字节 / `E374C75FC50055F4E1A3EC682537DCE434CE5AC8296CCE12E8D45AF1B813124C`、sha512 `9AlGb5JPHrj6PbZLnfV55GXl3ro1gBtryJfsNFmM+bLHcOka0MahYcvMemlFX39FUKwPYGN/7cQMqZd8bX3Cew==`、`size 115492059`、`releaseDate 2026-12-18T06:46:54.269Z`。Release `v1.0.56` 为 latest（非 draft、非 prerelease）；`v1.0.55` 保留。桌面/下载最终为 1.0.56（旧 1.0.55 移除）。
- **1.0.55 → 1.0.56 应用内更新（已实测）**：19:16:51 下载 100% → 19:16:53 安装 → 重启为 1.0.56（PID 9500 / 重启后 18656）；`/health` 的 `device=cuda`、171257 保留；7 天 live 进程继续运行。
- 1.0.56 内容：元始训练室「上线与 7 天模拟盘」与门控微调（独立宏观研究模拟账户，见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)）；7 天 run 已启动（19:14:52Z → 12-24 19:14:52Z，loop PID 35372，30s tick）；warmup 656/656/149、equity 93,410.26（−6.59%）、acc 52.13%、hc 51.96%@31.10%（204）；首轮微调 ACCEPTED（holdout 128；0.5469→0.6953；`ys-macro-ft-20261217-191516`）；live 交易到 19:16Z 为 0，7 天最终结果未知；进程不保活。**不改变主 D-01 paper/171257。**
- 验证：全量 Node 444/443/1（Windows symlink 环境）；YUANSHI UI 24/24；macro platform 12/12；macro Python 20/20（macro 10 + live 10）；quant-toolbar 1/1；1.0.56 CI 以 lead 推送后为准。截图 `docs/demo/19-macro-live-7days.png`；Release 描述用 [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)。

### 1.0.55（上一版）

- 交付安装包：`D-01-Cockpit-Setup-1.0.55.exe`，**115,465,922 字节**，SHA-256 `7A1925608F9F0390BF94F46E43E62E7F3D9ED157EC2FC669CCEA70BC1A9932B7`；blockmap 121,407 字节、SHA-256 `C547F10CCFD120BB74724FBB0DA1A6AF46FFB43823CC0E186F53F25AF8468BC5`；`latest.yml` 356 字节、SHA-256 `D2F0724794FCCBD653D99DA2A82AF796C445A5E48950FD73BA1AC77E32AFE567`、sha512 `Z/WJy09eqWm/DGOSx5VLzKUalx+4sZ2GUfJyuzReSwCXB5AOU2W8KbTBTVmGnwqIZ1z1Gkgro/Pe1C20n6hb/g==`、`size 115465922`、`releaseDate 2026-12-17T18:54:09.088Z`。Release `v1.0.55` 为 latest（非 draft、非 prerelease），资产含 exe、blockmap、latest.yml（文档/截图由 lead 随后补）；`v1.0.54` 保留。
- **1.0.54 → 1.0.55 应用内更新（已实测）**：约 02:52（本地时间；日志 UTC 18:52）点 pill「发现新版本 v1.0.55 · 点击更新」→ 18:52:18 下载 75% → 18:52:20 downloaded → 18:52:21 installing → `quitAndInstall` → 18:52:31 `updater ready: current=1.0.55`（新进程 PID 39844，安装版 FileVersion 1.0.55）；重启后 CUDA 服务与训练 state 保留（最终核对见 `WINDOWS-APP.md`/本机日志）。1.0.55 新增元始训练室（宏观增强研究模型，见 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)）与量化页 `v3.8.4` 版本徽标清理；`engine=yuanshi`、运行回退与无 GPU 提示沿用 1.0.54。
- 1.0.55 的验证：量化页 `tests/quant-toolbar.test.mjs` 1/1；`tools/yuanshi_macro/tests/test_macro.py` 10 条；平台/UI 宏观测试；全量 Node 436 项 / 435 pass / 1 为本机 symlink 环境失败（以 lead 最终复核为准）。宏观结果 65% 未达到、netMean 全负、未接 forecast/paper；不要写成线上成绩。
- 同版本重建说明：第一次 1.0.55 构建（115,465,865 字节 / SHA-256 `85E3C9ED…`）用于上面的 1.0.54→1.0.55 更新实测；之后修复训练室“耗时 37680s / 4h”显示 bug（秒/毫秒混用）并重建最终版（115,465,922 / `7A192560…`，blockmap 121,407 / `C547F10C…`，latest.yml 356 / `D2F07247…`，sha512 `Z/WJy09…`、releaseDate `2026-12-17T18:54:09.088Z`），替换 Release 三资产并本机静默重装最终版。同版本重建不会触发已装客户端更新；以后正常发版递增版本号。截图：`docs/demo/16-macro-training-room.png`、`17-macro-training-report.png`；`18-quant-no-version-badge.png` 随后补。
- 本版 `make-installer` 前的 `build.mjs`、runtime 同步、latest.yml 校验、更新实测流程与 1.0.54 相同，按第 2 节执行。

### 1.0.54（上一版）

- 交付安装包：`D-01-Cockpit-Setup-1.0.54.exe`，**115,406,677 字节**，SHA-256 `BA730C949F4BE1FD5318A623E574FC7ADB203DA57B3F84475C6A2086A7DD9FDC`；blockmap 121,327 字节；`latest.yml` 356 字节，sha512 `wFafHLhtol2e6ty7g+VreaDNLZKIJ7R5uwVtHPxSoYVmWFyd2o6ez3SXoAM0wntp9jq7dCINmNO7b4JFTT26Fg==`，`releaseDate 2026-12-17T18:16:01.489Z`。Release v1.0.54 为 latest（非 draft、非 prerelease），资产含 exe、blockmap、latest.yml 以及 `RELEASING.md`、`RUNTIME-COMPATIBILITY.md`、`RELEASE-NOTES-v1.0.54.md`；桌面与「下载」已放同一安装包（旧 1.0.53 Setup 已从这两处移除，Release v1.0.53 保留）。
- 1.0.53 → 1.0.54：02:12:33 点检查更新 → 02:12:35 发现 v1.0.54 → 02:12:38 点更新 → 02:12:53 下载完成（约 15 秒，含 blockmap 分段）→ 02:12:55 `quitAndInstall` → 02:13:04 重启为 1.0.54 → 02:13:09 CUDA 服务 healthy（1641ms）→ 02:13:10 up-to-date；`device=cuda`、`unified_active=3`、171257 模型/2 持仓/4 预测保留。
- 同版本重建说明：第一次 1.0.54 构建（115,406,574 / SHA-256 `24F9D785…`）用于上面这次 1.0.53→1.0.54 实测。随后修正“CPU 运行时设备卡仍显示训练时 GPU”的 UI 问题，重建为最终版（115,406,677 / `BA730C94…`）并替换 Release 资产；已装客户端只比较版本号，不会把同版本新二进制前更新，所以本机用静默重装更新到最终版，桌面/下载也换成最终版。Release 说明与 `WINDOWS-APP.md` 已写明这一区别。以后正常发版请递增版本号。
- CPU / 强制 CPU / rules / fallback 的实拍与命令记录见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md) 第 7 节和 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md)；截图在 `docs/demo/08–15`。`fallbackEngine=flat`、`autoFallback=false` 仅由自动化测试覆盖；无 Python/torch 与 macOS 未做本轮实机验证。
