# D-01 Cockpit v1.0.55

2026-12-18 · Windows x64 安装版（应用内更新）

本版在「元始」页加入 **元始训练室 · 宏观增强模型**（研究预览），并清理量化页工具栏里多余的版本徽标。线上模型仍是 `ys-unified-20261217-171257`，纸面决策与账本不变。

## 安装与更新

- **已装 1.0.54**：点标题栏更新 pill「发现新版本 v1.0.55 · 点击更新」→ 下载 → 自动重启安装。本次实测：18:52:18 下载到 75% → 18:52:20 下载完成 → 18:52:21 进入安装 → 18:52:31 新进程启动（`updater ready: current=1.0.55`，PID 39844；安装版 FileVersion 1.0.55）。重启后为 1.0.55，CUDA 服务与训练 state 保留；最终核对见 [WINDOWS-APP.md](WINDOWS-APP.md) 与 `app-update.log`。
- **已装 1.0.53**：可直接在标题栏检查更新；更新通道会先到 1.0.55（1.0.54 的引擎命名、运行与回退、无 GPU 提示也包含在内）。
- **新装**：从 [v1.0.55 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.55) 下载 `D-01-Cockpit-Setup-1.0.55.exe`（桌面/「下载」目录也由 lead 放置同一文件），按用户安装，无需管理员。1.0.51 便携包不参与应用内更新。
- **Release 资产**（当前 latest，非 draft、非 prerelease）：

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.55.exe` | 115,465,922 | `7A1925608F9F0390BF94F46E43E62E7F3D9ED157EC2FC669CCEA70BC1A9932B7` |
| `D-01-Cockpit-Setup-1.0.55.exe.blockmap` | 121,407 | `C547F10CCFD120BB74724FBB0DA1A6AF46FFB43823CC0E186F53F25AF8468BC5` |
| `latest.yml` | 356 | `D2F0724794FCCBD653D99DA2A82AF796C445A5E48950FD73BA1AC77E32AFE567` |

`latest.yml`：`version: 1.0.55`、`size: 115465922`、`releaseDate: 2026-12-17T18:54:09.088Z`、`sha512: Z/WJy09eqWm/DGOSx5VLzKUalx+4sZ2GUfJyuzReSwCXB5AOU2W8KbTBTVmGnwqIZ1z1Gkgro/Pe1C20n6hb/g==`、`path: D-01-Cockpit-Setup-1.0.55.exe`。上一个 `v1.0.54` Release 保留，供手动重装/回滚。

同版本重建说明：第一次 1.0.55 构建（115,465,865 字节 / SHA-256 `85E3C9ED…`）用于上面的 1.0.54→1.0.55 更新实测，已成功。之后发现训练室“耗时 37680s / 4h”的显示 bug（秒/毫秒混用），修 UI 后重建为最终版（115,465,922 字节 / `7A192560…`），替换 Release 三个资产并本机静默重装最终版。已装客户端只比较版本号，不会把同版本新二进制当作更新；桌面/「下载」与 Release 最终资产是 115,465,922 这版。更新实测与最终重建版的版本号相同，耗时显示以最终版为准（37.7s）。

## 本版改动

**元始训练室 · 宏观增强模型（研究预览）**

- 「元始」页新增 `◆ 元始训练室 · 宏观增强模型` 卡片，标有「研究预览 / CNN + 多源宏观」。可**开始 4 小时长训**、**快速验证**、**停止训练**；运行时每 3 秒、空闲每 10 秒轮询 `GET /d01/api/yuanxi/macro/status`。
- 页面展示：阶段（准备数据/训练中/验证中/在线适应/已完成/已停止/失败）、epoch 与 seed、耗时/ETA、train loss、val acc、val 高置信度 acc + 覆盖、val_net、实时曲线（loss / acc / high-conf）、日志尾、数据覆盖、逐 profile 表、overall/confidence、online 结果（历史回放）与限制说明。
- 训练只写 `<状态根>/state/yuanxi/macro/`（默认 `~/.dsh/d01-quant/state/yuanxi/macro/`，`D01_STATE_DIR` 可改）；**不改变线上 171257、不参与 paper 决策、不改 active map/预测/持仓/账本**。页面明确“65% 是目标，不是保证”，未达到会如实显示。
- 控制面：`POST /d01/api/yuanxi/macro/start`（`maxHours` 1–24，默认 4；`quick`、`online`、`epochs` 可选）、`POST /d01/api/yuanxi/macro/stop`、`GET /d01/api/yuanxi/macro/status`；CLI `node scripts/yuanshi-macro-train.mjs start|status|stop`。开始按钮实际参数：`--device cuda --profiles 4h,8h,12h,24h --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --online`。训练器在 Project-YUANSHI 的 `tools/yuanshi_macro/`。

**真实结果摘要（研究模型，不是线上成绩）**

- 模型：116 维输入（动态 102 + 静态 14；K 线技术 24 + 加密 11 + 宏观 19 资产×2 + 政策 12 + 时间/事件 17）、序列 32；1D CNN + MLP，**137,122 参数**；CUDA、RTX 4060 Ti、`torch 2.6.0+cu124`、峰值显存约 64MB。
- 当前默认 report（LB 配置；1.0.56 前重训为 `ys-macro-20261217-191405`，同配置/同指标；长周期 4h/8h/12h/24h，3 seeds，早停 19/27/16 epoch，共 62 epoch，约 35–37.7 秒）：test overall acc **0.5172**、netMean **−0.002347**、hitRateAfterCost 0.4358；20% 高置信度档 **0.5478 @ 实际覆盖 21.4%（n=1,298）**、10% 档 0.5581 @10.2%（n=620）、30% 档 0.5335 @30.8%（n=1,865）。4h 0.5181（hc 0.5858@13.5%）、8h 0.5311（0.5448@29.1%）、12h 0.5034（0.5362@27.2%）、24h 0.4991（0.4860@33.5%）。train 0.7397 / val 0.5251。
- 同批其他真实 run：全量 5 profile 24 epoch = 0.5127 / hc20 0.5282；正则版 = 0.5100 / 0.5254；quick = 0.4922 / 0.4854；长周期 3 seeds×80 epoch 无早停（LA，148.1 秒）= 0.5190 / hc20 0.5308；单 seed 长周期诊断 L24 = 0.5244 / hc20 0.5708 / hc10 0.5864（n=620，11.4%）。**所有 run 的 overall 为 0.492–0.524，20% 档为 0.485–0.571，10% 档最高 0.586；65% 未达到；netMean 全为负（约 −0.0016 到 −0.0023），低于 alwaysDown 基线（−0.00094）。**
- 在线：LB 24 步 accepted 14 / rejected 10，before 0.5172 → after 0.5446（含适应步 in-sample），walkForward 0.5328（更新前样本外）。这是历史 walk-forward 回放与独立滚动 holdout 门控，不是实盘反馈；“越用越强”不保证。未接 forecast / paper / 实盘。
- 详细数据、逐 profile、阈值与 coverage、在线表、数据源与因果对齐见 [YUANSHI-MACRO.md](YUANSHI-MACRO.md) 与 Project-YUANSHI 的 `data/yuanxi-macro/RESULTS.md`；复现命令在 [YUANSHI-MACRO.md](YUANSHI-MACRO.md) 第 7 节。

**量化页版本徽标清理**

- 去掉「设置」右侧的 `v3.8.4` 徽标：`packages/d01-quant/client.js` 不再渲染 `SuiteVersion`。工具栏不再显示两套版本号；应用版本仍在标题栏/更新 pill 与安装版 FileVersion 里，DSH 插件自身版本不在该工具栏显示。`tests/quant-toolbar.test.mjs` 1/1 通过。

- 截图：`docs/demo/16-macro-training-room.png`（元始训练室，耗时显示 `38s / 4h`）、`docs/demo/17-macro-training-report.png`（在线适应与数据/限制）、`docs/demo/18-quant-no-version-badge.png`（量化页 `设置` 右侧只剩 `设置 / 刷新`，没有 `v3.8.4`）。

**1.0.54 的改动继续保留**

- 引擎名 `yuanshi`（旧 `unified` 别名归一化；模型版本仍 `ys-unified-*`）、元始页「运行与回退」、`engine=rules`、`autoFallback`/`fallbackEngine`、无 GPU 自动 CPU 与提示、macOS 用 DSH/`.sh` + CPU 的说明，详见 [RELEASE-NOTES-v1.0.54.md](RELEASE-NOTES-v1.0.54.md) 与 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。

**文档**

- 新增 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)（研究阶段说明、数据/因果、模型、真实结果、训练室、限制）；README/README.en、QUICKSTART、UNIFIED、DEMO、RELEASING 增加训练室/1.0.55 入口；CHANGELOG 顶部新增 `1.0.55` 条目。1.0.56 的上线与 7 天模拟盘见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) 与 [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)。

## 验证

- **1.0.54 → 1.0.55 应用内更新（已实测）**：02:52 左右（本地时间；日志 UTC 18:52）点更新 pill → 下载（18:52:18 75%、18:52:20 downloaded）→ 18:52:21 installing → `quitAndInstall` → 18:52:31 `updater ready: current=1.0.55`，新进程 PID 39844；安装版 FileVersion 1.0.55。重启后 CUDA 服务与训练 state 保留（最终核对见 [WINDOWS-APP.md](WINDOWS-APP.md) 与本机 `app-update.log`）。
- 量化页 `tests/quant-toolbar.test.mjs` 1/1；训练器 `tools/yuanshi_macro/tests/test_macro.py` 10 条离线单测通过（含因果测试）；D-01 侧宏观控制面/UI 测试见 `tests/yuanxi-macro-platform.test.mjs`、`tests/yuanxi-ui.test.mjs`。1.0.55 全量 Node 回归：436 项 / 435 pass / 1 为本机符号链接环境失败（以 lead 最终复核为准）。
- 宏观结果只来自上述真实训练（CUDA，RTX 4060 Ti）；没有把训练集、val 或 in-sample `afterAcc` 当作 test 成绩；65% 未达在报告、UI、Release 说明中一致写明。

## 已知限制

- 安装包未签名，SmartScreen 可能提示；更新依赖 GitHub，需要时按 [RELEASING.md](RELEASING.md) 设 `D01_UPDATE_PROXY`（默认探测本机 7890）。不支持应用内降级或同版本替换；回滚保留上一版安装包手动重装。
- 桌面包不内嵌 Python/torch；运行统一模型/宏观训练需要本机 Python 环境（`YUANSHI_PYTHON` 可指定）。宏观训练器 CPU 可回退但更慢；GPU 只在 RTX 4060 Ti + `torch 2.6.0+cu124` 上验证。
- 宏观模型仍是研究预览：**65% 未达到**；overall 0.492–0.524、20% 档 0.485–0.571、10% 档最高 0.586；`netMean` 全负、低于 alwaysDown；1h 噪声大、24h test 仅 535 样本；高置信度 test 实际覆盖会偏离目标，必须与 coverage/samples 同引。**未接 forecast/paper/实盘，也不改变线上 171257 的成绩与结论。**
- 4 小时是 `--max-hours` 上限，不是每次都跑满：LB 37.7 秒、LA 148.1 秒即完成；更久（240 epoch）没有提高 test，反而 train 到约 0.91（过拟合）。
- 数据限制：不是完整全球新闻/政治库；政策=Federal Register 关键词日计数 + 事件日历 + 跨资产代理；无 GDELT/Wikipedia/Polymarket 历史；FOMC 为公开日程近似；Yahoo 日线 2 年、政策从 2024-11 起；FRED/Stooq 不可用。
- 线上模型结果仍来自单次留出与少量纸面记录，不保证盈利；15m/5m 仍为 `rejected`，不是可交易周期。宏观模型不构成投资建议。
- macOS 没有 1.0.55 安装版（仅 `win32-x64`）；用 DSH 插件或仓库 `.sh` 脚本 + CPU 版 torch；不要下载 Windows Setup。

## 相关文档

- [YUANSHI-MACRO.md](YUANSHI-MACRO.md) · [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) · [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)
- [RELEASING.md](RELEASING.md) · [WINDOWS-APP.md](WINDOWS-APP.md) · [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md) · [YUANSHI-DEMO.md](YUANSHI-DEMO.md)
- Project-YUANSHI：[tools/yuanshi_macro/README.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/tools/yuanshi_macro/README.md) · [data/yuanxi-macro/RESULTS.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/RESULTS.md)
