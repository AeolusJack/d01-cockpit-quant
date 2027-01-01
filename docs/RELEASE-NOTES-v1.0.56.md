# D-01 Cockpit v1.0.56

> **2026-12-18 后续修复**：首轮 7 天 loop 的 live 边界时间差 1ms 导致 live 预测为 0；`finetune-once` 覆盖 `run.json`；旧 refresh warning 不清除。已修复并重启 7 天 run（06:44:22Z 起，ends 2026-12-25T06:44:22Z）。原因、验证与新的 warmup 数字见 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)。
> 修复后的 `live.py` 已同版本重建进 1.0.56 安装包（最终 exe **115,495,479 字节 / SHA-256 `6D219D50…9300`**、blockmap 121,379、latest.yml sha512 `9AlGb5JP…`、releaseDate `2026-12-18T06:46:54.269Z`）；桌面/下载/Release 三资产与本机已替换并静默重装。旧的 `B202F376… / 115,492,059` 是修复前构建，仅出现在本段历史说明里。

2026-12-18 · Windows x64 安装版（应用内更新）

本版给元始训练室加了「上线与 7 天模拟盘」：把宏观研究模型部署到它自己的独立模拟账户，开始 7 天 UTC 边界模拟盘，并支持手动/自动门控微调。**它不改变线上 171257、不改主 D-01 纸面账本、不真实下单**；65% 目标仍未达到，7 天最终结果现在还不知道。

## 安装与更新

- **已装 1.0.55**：标题栏更新 pill 出现「发现新版本 v1.0.56 · 点击更新」→ 下载 → 自动重启安装。已实测：19:16:51 下载 100% → 19:16:53 进入安装 → 重启为 1.0.56（PID 9500 / 重启后 18656）；`/health` 的 `device=cuda`、`171257` 保留，7 天 live 进程继续运行。
- **已装 1.0.54/1.0.53**：通过同一更新通道可到 1.0.56（包含 1.0.54 的 `engine=yuanshi`/运行回退/无 GPU 提示、1.0.55 的元始训练室与版本徽标清理）。
- **新装**：从 [v1.0.56 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.56) 下载 `D-01-Cockpit-Setup-1.0.56.exe`（桌面/「下载」目录也已由 lead 放置最终 1.0.56，旧 1.0.55 从桌面/下载移除）；按用户安装，无需管理员。1.0.51 便携包不参与应用内更新。`v1.0.55` Release 保留供手动重装。
- **Release 资产**（当前 latest，非 draft、非 prerelease；文档/截图由 lead 随后补）：

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.56.exe` | 115,495,479 | `6D219D5019B4CC8FDCC31E972AB5B4DAED14958067ABA4BEB59D2D78D33F9300` |
| `D-01-Cockpit-Setup-1.0.56.exe.blockmap` | 121,381 | `39D29EE768E13526174B3EA6C7A19FC34AAF8FCDC771CC777662BACE1CFB9277` |
| `latest.yml` | 356 | `E374C75FC50055F4E1A3EC682537DCE434CE5AC8296CCE12E8D45AF1B813124C` |

`latest.yml`：`version: 1.0.56`、`size: 115492059`、`releaseDate: 2026-12-18T06:46:54.269Z`、`sha512: 9AlGb5JPHrj6PbZLnfV55GXl3ro1gBtryJfsNFmM+bLHcOka0MahYcvMemlFX39FUKwPYGN/7cQMqZd8bX3Cew==`、`path: D-01-Cockpit-Setup-1.0.56.exe`。

## 本版改动

**元始训练室：上线与 7 天模拟盘（独立研究账户）**

- 元始训练室新增 `上线与 7 天模拟盘` 区（截图 `docs/demo/19-macro-live-7days.png`）：未上线时提示“线上仍是统一模型 171257…独立研究账户”；按钮有 **上线模型并启动 7 天模拟盘**、**下线并停止模拟盘**、**启动 7 天模拟盘**、**停止模拟盘**、**微调模型（经验回放 + 门控）**。
- 展示：已上线/下线、版本、阈值/档位、profiles、上线时间、来源；模拟盘状态（未上线/未运行/启动中/预热中/运行中/已暂停/已停止/已完成/出错）、运行窗口/剩余时间、ticks、预测/结果/模拟交易/平仓/持仓、权益/收益率/准确率/高置信度、经验样本、自进化 accepted/rejected/rounds 与最近一轮 `before→candidate`；运行中每 3 秒、空闲 10 秒轮询 `GET /d01/api/yuanxi/macro/status`。
- 控制面：`POST /d01/api/yuanxi/macro/deploy`（`{active:true, days:7, startLive:true}` 上线并启动；`{active:false}` 下线）、`POST .../live/start`（`{days:7}`）、`POST .../live/stop`、`POST .../finetune`；脚本 `node scripts/yuanshi-macro-train.mjs deploy|live-start|live-stop|finetune|status`；训练器 `Project-YUANSHI/tools/yuanshi_macro/live.py`。
- **边界**：模拟盘是宏观家族自己的独立 paper 账本（`state/yuanxi/macro/live/ledger.json`），**不与主 D-01 `state/paper.json` 混用、不真实下单、不改变线上 171257 与 active map**；“上线”只让宏观模拟盘使用部署的 `MacroCNN`，主 D-01 纸面/线上仍是 171257。接主账本/服务 forecast 是下一步，本轮没做。

**真实 7 天 run（2026-12-17 19:14:52Z 启动，运行中）**

- 部署：`active=true`、profiles `4h,8h,12h,24h`、threshold **0.1928419**（验证集 20% 高置信档 `|p−0.5|`）、initialCapital 100,000；基线 `ys-macro-20261217-191405`（与 1.0.55 LB 同配置/同指标：overall 51.7162%、hc20 54.7766%@21.4%、hc10 55.8065%@10.2%）；窗口 19:14:52Z → **2026-12-24T19:14:52Z**（7 天）；loop 30 秒 tick，`nextTickAt=20:03:00Z`（20:00Z 边界 + grace 180s）。
- **Warmup（启动时的历史回放，非实时/非未来样本外）**：窗口 2026-12-03T19:59:59Z..2026-12-17T15:59:59Z，**656 forecasts / 656 outcomes / 149 笔模拟交易（全部平仓、0 持仓）**；equity **100,000 → 93,410.26（−6.59%）**；overall acc **52.13%**；高置信度 **51.96% @ 实际覆盖 31.10%（204 样本）**（阈值取 val 20% 档，warmup 实际 31.1%——分布漂移）；经验 656。
- **手动/自动门控微调（第一轮 19:15:14Z，ACCEPTED）**：holdout=最后 ≤128 条经验（不参与训练）；训练=其余经验+最近 512 条 test-safe replay（trainSamples 2048 / replay 1520）；候选=全部 seed 微调 AdamW lr 2e-4、1 epoch、batch 256、CE+0.1×SmoothL1。**beforeAcc 0.546875 → candidateAcc 0.695312；beforeNetMean −0.00049947 → +0.00479383**；保存 `models/ft-20261217-191516.pt`，deploy 切到 **`ys-macro-ft-20261217-191516`**（保留 active/threshold/profiles/initialCapital）；`evolution` rounds=1 / accepted=1 / rejected=0；`live/log.jsonl` 有 `candidate_promoted`。
- **Live 状态**：19:15:30Z 快照 `state=running`、ticks=2、`lastError=null`；截图时 ticks=6，但 `forecasts/outcomes=656` 仍全部来自 warmup、live 交易 0 笔；第一个 live 预测要到 20:00Z 边界（+grace，20:03:00Z）才产生。7 天最终收益/胜率以 state 文件为准，**现在不能声称**。
- 自动微调条件：outcomes≥24、自上次后新增≥24、距上次≥10 分钟（首次 warmup 后可触发一轮），且 `deploy.active`；手动按钮/`finetune` 随时可用。门控要求候选在 holdout 上 acc 严格更高（平手看 netMean）；`accepted` 是历史 replay 的局部比较，**不等于实盘更强**，不保证“越用越强”。
- 结束/停止：`endsAt` 后 `state=done` 退出；`live/stop.flag` 优雅停止；下线（`deploy.active=false`）→ `paused`（不新开仓、pending 仍结算、不退出）；**进程不保活**（休眠/重启/被杀不会自动恢复），7 天后需重新上线/启动；新 run 重置本轮 live 账本/forecasts/outcomes/experience 并重新 warmup（evolution 保留），中断 pending 不续跑。

**1.0.55 的内容继续保留**：元始训练室（宏观增强研究模型）、量化页 `v3.8.4` 版本徽标移除；1.0.54 的 `engine=yuanshi`、运行回退、无 GPU 提示、macOS 说明继续有效。

**文档**：新增 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)（部署/上线、warmup、7 天生命周期、门控微调、快照、UI/命令、独立边界、简化与限制）与本文；README/README.en、CHANGELOG、QUICKSTART、UNIFIED、YUANSHI-MACRO、YUANSHI-DEMO、RELEASING、RUNTIME 增加 1.0.56 与上线入口。

## 验证

- **1.0.55 → 1.0.56 应用内更新（已实测）**：19:16:51 下载 100% → 19:16:53 安装 → 重启后 1.0.56（PID 9500 / 重启后 18656）；`/health` 的 `device=cuda`、171257 保留；7 天 live 进程继续运行。
- 测试：D-01 全量 Node **444 / 443 pass / 1 fail**（Windows symlink 环境）；YUANSHI UI **24/24**；macro platform **12/12**；macro Python **20/20**（`tools/yuanshi_macro/tests`：macro 10 + live 10，离线 <1s）；quant-toolbar **1/1**。1.0.55 的 CI 修复（POSIX zombie + package-lock）后 macOS 24 通过；1.0.56 最新 CI 由 lead 推送后看（以 lead/CI 最终复核为准）。
- 真实数据：以上 7 天 run 的 warmup/微调数字来自本机 `state/yuanxi/macro/` 与 `data/yuanxi-macro/live_snapshot/`（19:16Z 前后快照）；截图 `docs/demo/19-macro-live-7days.png`。

## 已知限制

- **独立研究模拟账户**：不是主 D-01 paper 账本、不是真实成交、不保证收益；主 D-01 纸面/线上仍是 171257，未用 MacroCNN 做决策；接主账本/服务 forecast 未做。
- **warmup 是历史回放**（14 天 ∩ test-safe 段），不是未来样本外；当前权益 **93,410.26 / −6.59%** 与 acc 52.13%、hc 51.96%@31.10% 是回放结果；live 交易截至快照 0 笔；**7 天最终结果未知**，不要提前写成盈利/胜率。
- 模拟成交简化：entry=bar t 收盘、exit=bar t+1 收盘、16bps 往返成本；无滑点/资金费/杠杆；每笔 notional=入场权益×10%、最多 8 并发仓；权益只随平仓变化（不逐 bar 盯市）。与真实执行/主账本不同。
- 微调 holdout 仅 **≤128 条**；`beforeAcc/candidateAcc` 是历史 replay 局部比较，`accepted ≠ 实盘更强`；之后仍可能被 rejected；不保证“越用越强”；**65% 目标仍未达到**（整体/高置信度都未达；1.0.55 研究结果整体 0.492–0.524、hc20 0.485–0.571、hc10 最高 0.586、netMean 全负）。
- 高置信度阈值来自 val 20% 档（0.1928419），warmup 实际覆盖 31.10% 与目标 20% 不同——必须与 coverage/samples 同读；小样本/分布漂移都会让数字波动。
- 进程不保活：detached 运行；机器休眠/重启/被杀不会自动恢复；7 天后 `done` 需重新上线/启动；`stop.flag` 优雅停止；新 run 重置本轮账本并重新 warmup（evolution 保留）；中断 pending 不续跑。
- 数据/模型限制同 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)：无完整全球新闻/政治库；1h 噪声大、24h 样本少；本轮只部署 4h/8h/12h/24h；GPU 仅在 RTX 4060 Ti + `torch 2.6.0+cu124` 验证。
- 未签名、不内嵌 Python/torch；macOS 无 1.0.56 安装版（用 DSH/`.sh` + CPU 版 torch）；不支持应用内降级/同版本替换；模型结果不构成投资建议。

## 相关文档

- [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) · [YUANSHI-MACRO.md](YUANSHI-MACRO.md) · [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) · [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)
- [RELEASING.md](RELEASING.md) · [WINDOWS-APP.md](WINDOWS-APP.md) · [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md) · [YUANSHI-DEMO.md](YUANSHI-DEMO.md)
- Project-YUANSHI：[data/yuanxi-macro/LIVE.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/LIVE.md) · [tools/yuanshi_macro/README.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/tools/yuanshi_macro/README.md)
