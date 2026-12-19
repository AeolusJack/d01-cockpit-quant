# YUANSHI-Macro 上线、7 天模拟盘与主引擎 `engine=macro`

> 2026-12-18 · 桌面 **1.0.57** 起。相关：[YUANSHI-MACRO.md](YUANSHI-MACRO.md)（研究模型与 65% 目标）· [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md) · [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)（1.0.56 的 live 边界 1ms 问题与修复）· [运行环境与回退](RUNTIME-COMPATIBILITY.md)。
> 流程/字段/简化/实测的原始说明见 Project-YUANSHI 的 [`data/yuanxi-macro/LIVE.md`](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/LIVE.md)；快照见 `data/yuanxi-macro/live_snapshot/`。

**一句话：** 1.0.57 起，元始宏观模型不再只是独立模拟盘：D-01 新增主引擎 **`engine=macro`**，在 `engine=macro` 时主 D-01 的纸面（以及同一 engine 下的实盘路径）使用 `state/yuanxi/macro/deploy.json` 指向的宏观模型；独立「元始宏观模拟盘」仍是单独的 experiment/experience 账户，负责 live 预测、结算、经验与门控微调。**当前主 D-01 纸面已切到 macro 并运行（4h、4 品种、paper、100,000）；实盘尚未启用：没有交易所密钥、`trading.mode=paper`、没有真实下单。** 模型 65% 目标仍未达到，warmup 是历史回放；7 天最终结果未知，不保证盈利。

## 0.0 2026-12-18 16:35Z 实盘启用（最新；覆盖下方 0/0.1 的“实盘未启用”状态）

- 用户已配置 OKX 实盘 API 密钥并关闭模拟盘：`venue/test` → `ok=true, env=live, simulated=false`；**OKX 实盘权益 5.9788 USDT、可用 5.9860、0 持仓**（`venue/positions` 0）。
- 16:35Z 停止主纸面（runId `8c2c4dfb…`，100,000 U、0 仓、0 交易；备份 `C:\deepseek-harness\pre-live-20261218`）；`capital.source='venue'`（按 OKX 实际权益 5.98 U，不用 100k）；`trading.mode='live'`、`liveEnabled=true`、`okx.simulated=false`、`shadow=false`、`engine=macro`、4h、universe 4 品种、2x isolated 未改。
- **实盘会话 `runId=47df0075-1b3c-416f-9c9d-9163cf1962a8` running**（`baselineEquity=5.98`，goals `{profitPct:999, lossPct:50, hours:168, maxTrades:99999}`，约 16:35:56Z 起，7 天 / -50% 上限；risk derisk 仍在）；`venueInfo={live:true, liveEnabled:true, simulated:false, shadow:false, configured:true}`；首 tick `reconcile.ok=true`、`recovery.blocked=false`、0 订单/0 交易/0 持仓。
- **截至 16:37Z 没有真实订单**：full 新 loop run（08:25:39Z，pid 42032）下一 live 4h/8h 边界 **12:00Z（本地 20:00，grace→约 12:03Z）** 才生成 live；仅 `|p−0.5| ≥ 0.20618413` 且主引擎 tick 消费时才可能真实开仓。下一 20:00 边界是否高置信/是否成交以 state/OKX 为准；不提前写成已成交/已盈利。
- **小账户**：约 5.98 U、2x；OKX 最小合约名义约 BTC 4.46 / ETH 1.43 / SOL 0.55 / BNB 4.32 U（按当时价；`ctVal/minSz` 实查）；D-01 按实际权益风控分配，**BTC/BNB 可能因低于最小下单量被跳过/拒单**，ETH/SOL 更可能满足；可能亏损全部 5.98 U。需入金或调风险/杠杆才能四品种都可交易（不建议盲目加杠杆）。实盘成交/滑点/手续费**未回灌** experience；微调仍由独立 loop 同信号 1-bar 结果驱动；65% 未达、不保证盈利。
- 截图 `docs/demo/27-live-okx-session.png`（实盘·运行中、5.98、0 持仓、168h/-50%）、`28-live-yuanxi-full.png`（full active + 实盘顶栏）、`26-forecast-waiting-neutral.png`（等待 live 灰显）。上面 0/0.1 的“主纸面 running / 实盘未启用”是 16:35Z 前的状态，已被本节覆盖。

## 0. 1.0.58 更新：full 部署、手动回退、loop 重启（覆盖下方 1.0.57 状态）

> 2026-12-18 08:26Z：当前 `engine=macro` 部署 **full `ys-macro-20261218-081830`**（341 维 / 440,354 参数，阈值 `.20618413`；见 [YUANSHI-ALL.md](YUANSHI-ALL.md)），不是 1.0.57 的 `ft-064452`（116 维、`.1928419`）。模型版本区宏观组 4 个（full active；`191405` baseline、`ft-064452`、`ft-191516` archived），archived 行有「部署 / 回退到此版本」——回退=deploy 旧版本（无单独 rollback 路由）；阈值按版本 sidecar 自动切；主引擎下一 tick、loop 下一 live 边界生效；运行中 loop 不因 deploy 重启；旧 slot 旧版本行被忽略（`version_mismatch`，灰显/flatten）。真实操作 `ft-064452 → ft-191516 → full 081830` 两次 deploy 均未重启 pid 12580（阈值 .1928419→.20618413）；之后因 full 需新 `live.py`，lead 手动停旧 loop（08:25:37Z）并起新 run（08:25:39Z，pid **42032**，ends 2026-12-25T08:25:39Z，nextTick 12:03:00Z）——不是 deploy 行为。新 run warmup（**历史回放，且 full 训练见过部分段，非干净未来样本外**）：656/656、176 trades、equity 100,000→**100,886.86（+0.89%）**、overall **59.15%**、高置信 **66.39%@36.74%（241）**、exp 656；`evolution` accepted 2/rejected 1（3 轮）。**不能写成 65% 达标/未来准确率/稳定盈利。** 下一 live 4h/8h 边界 **12:00Z（本地 20:00，grace→约 12:03Z）**。主纸面仍 running（100,000、0 仓/0 trades）；08:00Z 首 8 条 live（base ft）全低于阈值 `.1928419` → highConf 0/traded 0、未开仓（不是故障）；full 新 run 无 08:00Z slot live 行 → 当前 `no_forecast`（灰）；下一 12:00Z 起 full 用 `.20618413` 生成 live，是否高置信/开仓未知，以 state 为准。实盘仍未启用（无密钥、`trading.mode=paper`、无真实下单）。界面/设置/`v3.8.4`/灰显改动见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)。下方 §0–§9 为 1.0.57 记录，保留历史。
## 0.1 1.0.57 的变更：从“独立模拟盘”到“主引擎 engine=macro”

1.0.56 时，宏观模型只在独立的 7 天模拟盘 loop 中生效，主 D-01 纸面/实盘不读取它；当时文档里的“不接主引擎/不改主纸面/主配置仍 yuanshi”是 1.0.56 的事实，**已被 1.0.57 取代**。现在：

| 项 | 1.0.57 现状 |
| --- | --- |
| 主引擎取值 | `yuanshi`（统一模型）、`mtf`、`ys`、`rules`、**`macro`**（元始宏观模型，新增） |
| 主 D-01 配置（当前真实 state） | `yuanxi.enabled=true`、`engine=macro`、`timeframe=4h`、`horizonBars=1`、`mode=primary`、`autoFallback=false`、`fallbackEngine=flat`、`stalePolicy=flatten`；`trading.mode=paper`；`universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]` |
| 主纸面 | 已 reset 为 100,000、无仓无交易；session `runId=8c2c4dfb-d119-4b9f-adf8-55439c1a8dd9`、`status=running`；目标 `{profitPct:999, lossPct:999, hours:168, maxTrades:99999}`（约 7 天持续运行，不设小额止盈止损；风控层仍在）；启动约 2026-12-18T07:06:30Z，ends 约 2026-12-25T07:06Z（本地 15:06）。07:07:17 tick 已用 `engine:"macro"`，`signals=0`（未到 16:00 边界）；**这是纸面，不是实盘**。旧 paper 备份在 `C:\deepseek-harness\pre-macro-main-20261218`（本机路径） |
| 实盘 | **已接同一 `engine=macro` 路径**（`trading.mode=live` 时主引擎走同一 adapter/风控/执行），但**当前没有任何真实下单**：`config.trading.okx` 无 apiKey/secret/passphrase、`okx.simulated=true`、`liveEnabled=false`；`binance` 无 key、testnet=true；`trading.mode=paper`。不能写成“已实盘/已用真钱” |
| 统一模型 `ys-unified-*` | registry 仍为 `171127 / 171221 / 171257` 三个（`171257` 仍为 unified active；旧结论不变），但**主 config 已不在 `yuanshi`**；`engine=macro` 时统一效果卡隐藏，统一模型未被主引擎使用；`171257` 只在切回 `engine=yuanshi` 时生效 |
| 宏观模型版本 | `state/yuanxi/macro/`：当前 deploy `ys-macro-ft-20261218-064452`（active·当前部署）；历史 `ys-macro-20261217-191405`（baseline，archived）、`ys-macro-ft-20261217-191516`（archived）。1.0.57 起模型版本区显示宏观组（见 §3） |
| 独立元始宏观模拟盘 | 仍在跑（loop pid 12580；当前 `state=running`，ticks 48+）；它负责 live 预测/结算/经验/门控微调，是独立的 experiment/experience 账户；与主 D-01 paper 账本分开 |
| 7 天窗口 | 独立 loop 新 run 从 2026-12-18T06:44:22Z 起（ends 2026-12-25T06:44:22Z）；主纸面 session 约 07:06Z–12-25T07:06Z。两者不是同一个账本/窗口 |

## 1. 主引擎 `engine=macro` 怎么用宏观预测

新增 `packages/d01-quant/quant/yuanxi/macro.js`：`prepareMacro`、`macroStatusView`、`macroModelsForStatus`、`macroTargets`、`macroPaths`。它只读 `<状态根>/state/yuanxi/macro/{deploy.json,report.json,live/forecasts.jsonl,live/status.json,models}`，**只吃 `source='live'` 的宏观 live 预测；warmup 永不进主交易信号**。规则：

- 只覆盖 BTC/ETH/SOL/BNB 四个永续；`universe` 设成这 4 个，避免经典策略混入。
- 只有 `highConf===true` 且 `confidence>=deploy.threshold`、`deploy.active===true`、对应 profile（当前 `4h`）有 live 预测时，才生成 trade signal；`confidence=|p−0.5|`，当前 `threshold=0.1928419`（val 20% 高置信档）。
- 时间映射：主引擎 `entryMs = slot`（如 `08:00:00Z`）；宏观 live forecast 的 `entryMs = slot − 1ms`（`07:59:59.999Z`，对齐 Binance close_time）；`validUntilMs = slot + span + grace`。`slot` 是当前 4h 的入场边界。
- 信号字段：`size = sign × clamp(0.30 + 0.60×confidence, 0.30, 0.60)`；`conviction=convictionFromSize(size)`；`net=±conviction`；`modelNet=±2×confidence`；`modelVersion=forecast.version`；`predictionId=macro_${tf}_${slot}_${symbol}`。方向和置信度来自宏观 live 预测；仓位与风控仍走 D-01 既有链路。
- 没有 live 预测、非高置信、或 deploy 不 active → covered 4 个品种、无 signal；`stalePolicy=flatten` 不会拿旧信号续用；**不会自动回退到 `rules` 当无信号**（当前 `autoFallback=false`、`fallbackEngine=flat`；`engine=macro` 不适用规则回退语义，缺信号即不新开）。
- 主 D-01 的 app/runner 每 60 秒 tick；`engine=macro` 时 runner tick 20 秒（`yuanshi-paper-runner.mjs`）。**下一 live 4h/8h 边界是 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z）**；主纸面在之后的下一个 60s tick 才会消费 live 信号。**截至 07:07Z 主纸面 `signals=0`、`trades=0`；不要写“16:00 已/一定产生交易”，实际以 state 为准**（lead 会在 16:05 左右补实际结果）。
- 主引擎不读独立模拟盘的 `live/ledger.json` 去下单；它用 loop 写的 live forecasts + deploy 阈值。宏观模型接入主纸面/实盘后，**真实成交/滑点/手续费/主纸面退出管理不会自动回灌到独立 loop 的 experience**：当前经验仍是“独立 loop 同信号、固定 1-bar 结果”；真实反馈闭环是下一步，未完成。

## 2. 模型版本区（1.0.57）

- 之前元始页「模型版本」只显示 unified registry 的 `ys-unified-*`；1.0.57 起 `yuanxi.models`/`macroModels` 同时包含宏观版本，分两组显示：统一模型（3 个 `ys-unified-*`）与**宏观模型**（`kind:'macro'`，标题“宏观研究模型 · 主引擎当前部署”）。
- 当前宏观组：`ys-macro-ft-20261218-064452`（active·当前部署）、`ys-macro-20261217-191405`（baseline，archived）、`ys-macro-ft-20261217-191516`（archived）；显示父版本/创建时间/profiles/门控。`engine=macro` 时统一效果卡隐藏；模型版本卡仍显示统一列表（3 个）+ 宏观组。
- 宏观版本**没有**统一的晋升/回退/拒绝按钮：部署与晋升由训练室「上线/微调」+ 独立 holdout 门控管理（`deploy.json`/`evolution.json`）；`manual refresh`/`start training`/`promote`/`reject` 对 macro 结构化拒绝（macro 版本由 deploy/微调门控管理）。
- 截图：`docs/demo/21-macro-main-engine-models.png`（模型版本区：统一 3 个 + 宏观组/当前部署）；`docs/demo/22-macro-main-paper-running.png`（lead 提供）。

## 3. 实盘：同 `engine=macro` 已接，但目前没有真实下单

- `engine=macro` 的同一 adapter/信号/风控/执行路径同时供 `trading.mode=paper` 与 `trading.mode=live` 使用；差别是 D-01 的 `trading.mode` 与交易 venue 配置。
- **当前现实**：`trading.mode=paper`；`okx.simulated=true`、`liveEnabled=false`、无 OKX API key/secret/passphrase；`binance` 无 key、`testnet=true`。所以**没有任何真实订单、没有真实盈亏**；不能写成“已实盘”“已用真钱赚钱”或“实盘已启用”。
- 要真实下单（用户操作）：在 设置 → 交易所 填 OKX API（交易权限，**不要开提现权限**；或 Binance 对应配置），关闭模拟盘、启用实盘并切 `trading.mode=live`；后续 venue/对账/最小下单由 lead 验证。**建议先用主纸面、小仓、保留 risk 与止损；不保证盈利，实盘风险由用户承担。**
- 宏观模型整体/高置信度远未达到 65%、warmup 为负；当前主纸面 100,000 是 reset 后的初始值，尚无交易。**“已接入实盘路径”不等于“实盘已验证/能赚钱”。**
- **08:00Z 首个真实 live 边界实测（2026-12-18）**：08:03:22Z 写入 8 条 live 预测（4h/8h 各 4 品种，prob .344–.418，confidence .082–.156），全部低于阈值 0.1928419 → highConf 0、traded 0；loop `liveForecasts=8`、pending 8；4h 约 12:00Z、8h 约 16:00Z 结算。主 adapter 读到 8 条 live 行（`liveForecasts=664` 含 warmup；slot 有效信号 0），主纸面 08:04Z tick signals=0、trades=0/opens=0（只做高置信，未强开）；无 `no bar row yet`/refresh 错误。下一 4h/8h 边界 12:00Z（本地 20:00）。

## 4. 独立元始宏观模拟盘与门控微调（仍在跑）

- 1.0.57 的独立 loop：`live/status.json`（08:04Z 快照）`state=running`、pid 12580、ticks 159、`lastError=null`、`deploy.version=ys-macro-ft-20261218-064452`；首个 live 边界 08:00Z 已产出 8 条（4h+8h 各 4 品种，全部非高置信 → highConf 0/traded 0）；下一 live 边界 12:00Z（本地 20:00）。
- 当前快照：`warmup 656 forecasts / 656 outcomes / 96 trades`、eq `99,691.57`（−0.31%）、acc `56.10%`、高置信 `57.76% @ 实际覆盖 17.68%`（116 样本）；trades 96、经验 656；这些是**新 run 的 warmup 历史回放**，非未来样本外。
- 首轮（1.0.56 时期）的 7 天 run 有 656/656/149、equity 93,410.26（−6.59%）与第一轮微调 `191405→ft-191516` 的记录；之后因 live 边界 `entry_ms` 差 1ms 导致 live 预测为 0，06:44:22Z 修复并重启新 run（ends 2026-12-25T06:44:22Z）。详见 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)。
- 微调：手动按钮/`finetune`（`POST /d01/api/yuanxi/macro/finetune` 或 `live.py --finetune-once`）或自动条件（outcomes≥24、自上次新增≥24、距上次≥10 分钟、deploy.active）；holdout=最后 ≤128 条经验（不参与训练）；训练=其余经验+最近 512 条 test-safe replay；候选=全部 seed 微调 AdamW lr 2e-4、1 epoch、batch 256、CE+0.1×SmoothL1；候选 holdout acc 严格更高（平手看 netMean）才晋升，保存 `ft-<UTC>.pt` 并更新 `deploy.version/modelPath`；否则保留旧模型。**holdout 只有 ≤128 条，accepted ≠ 实盘更强；不保证“越用越强”。**
- 晋升由训练室门控管理；`ft-20261218-064452` 是当前部署（由 loop 微调/上线流程产生）；历史 `ft-191516`、baseline `191405` 保留。`evolution.json`/`models/`/`deploy.json` 是宏观版本的事实来源。
- 1.0.57 主引擎在每次 tick 重新读 `deploy.json` + `live/forecasts.jsonl`：微调晋升/deploy 更新后，主引擎**下一 tick 使用新版本**；不需要重新发桌面版；也不会改 unified registry。
- 自动/手动微调、经验与门控来自独立 loop；主纸面/实盘真实成交、滑点、手续费、退出管理**未回灌**到 experience（下一步）。

## 5. 生命周期、简化与边界（仍然成立）

- **独立模拟盘模拟成交**：`entry=bar t 收盘`、`exit=bar t+1 收盘`、16bps 往返、无滑点/资金费/杠杆；每笔 notional=入场权益×10%、最多 8 并发仓；权益只随平仓变化（不逐 bar 盯市）。主 D-01 纸面/实盘走 D-01 自己的成交/费用/风控/账本，两者数值不可直接相加或互换。
- 主纸面/实盘是 `state/paper.json` 主账本；独立模拟盘是 `state/yuanxi/macro/live/ledger.json`；**两本账**。主纸面已 reset，旧 paper 备份在 `C:\deepseek-harness\pre-macro-main-20261218`。
- 7 天 loop：`endsAt` 后 `done`；`live/stop.flag` 优雅停止；`deploy.active=false` → `paused`（不新开仓、pending 仍结算、不退出）；新 run 重置本轮 live 账本/forecasts/outcomes/experience 并重新 warmup（evolution 保留）；中断 pending 不续跑；**进程不保活**（休眠/重启/被杀不会自动恢复），7 天后需重新上线/启动。
- 65% 目标仍未达到：baseline `ys-macro-20261217-191405` overall 51.72%、hc20 54.78%@21.4%、hc10 55.81%@10.2%、4h hc 58.6%@13.5%；全 run overall 0.492–0.524、hc20 0.485–0.571、hc10 最高 0.586；netMean 全负、低于 alwaysDown；warmup 当前为负收益；7 天最终未知。**不保证盈利/越用越强；不构成投资建议。**
- 高置信阈值来自 val 20% 档（0.1928419），独立 loop 的 warmup 实际覆盖 17.68%（新 run）/31.10%（首轮）等与目标 20% 不同；主引擎要求 `highConf===true && confidence>=threshold`；必须把准确率与覆盖率/样本一起读。
- 数据/模型限制见 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)：不是完整新闻/政治库；1h 噪声、24h 小样本；65% 未达；GPU 只在 RTX 4060 Ti + torch 2.6.0+cu124 验证。

## 6. UI、控制面与文件

- 元始页：引擎下拉/标签含 `macro`；统一效果卡在 `engine=macro` 时隐藏；模型版本区显示统一列表 + 宏观组（当前部署/archived，无统一 promote 按钮）；训练室「上线与 7 天模拟盘」仍可上线/下线、启动/停止、手动微调，显示版本/阈值/profiles/窗口/ticks/预测/结果/交易/持仓/权益/收益率/acc/高置信/经验/自进化 rounds。
- 路由：`GET /d01/api/yuanxi/macro/status`；`POST /d01/api/yuanxi/macro/{deploy,live/start,live/stop,finetune}`；`POST /d01/api/yuanxi/config` 接受 `engine:'macro'`。`yuanxi` 状态里 `engine`、`macro`（部署/目标/预测覆盖等）随 `engine=macro` 更新。
- 脚本：`scripts/start-yuanshi-paper.ps1 -Engine macro`（ValidateSet 已加 macro；保留 UTF-8 BOM；仍拒绝 `trading.mode=live`，实盘走 app 原流程，同一 `engine=macro` 自动生效）；`yuanshi-control.mjs --engine macro` 分支不训练/不刷新/不启动 `yuanxi_service`；`rules` 仍跳过；`.sh` 透传；`yuanshi-paper-runner.mjs` macro tick 20s；`start-yuanshi-paper.ps1 -Engine macro` 默认 timeframe/horizon 按 `config`（当前 4h）。
- 状态文件：主 config `state/config.json`、主纸面 `state/paper.json`；宏观 `state/yuanxi/macro/{deploy.json,report.json,evolution.json,models/,live/{status.json,run.json,stop.flag,log.jsonl,forecasts.jsonl,outcomes.jsonl,ledger.json,state.json},experience/}`；统一 `state/yuanxi/service/unified/`。快照 `data/yuanxi-macro/live_snapshot/`。
- 截图：`docs/demo/21-macro-main-engine-models.png`（宏观组 + 主引擎当前部署）；`docs/demo/22-macro-main-paper-running.png`。19/20 是 1.0.56 独立模拟盘时期截图，历史保留。

## 7. 与统一模型/171257 的边界（1.0.57）

- `ys-unified-20261217-171257` 仍是 unified registry 的 active（171127/171221 archived；active map `4h|1/8h|1/12h|1` 未变）；当前主 config `engine=macro`，所以主纸面/实盘不再用 171257，改用 deploy 指向的宏观模型（当前 `ys-macro-ft-20261218-064452`）。切回 `engine=yuanshi` 时 171257 仍可用；`engine=macro` 下统一效果卡隐藏、统一模型不参与主决策。
- 主纸面使用宏观预测的 `highConf` 高置信子集；仍走 D-01 的风险、仓位、止盈/止损/时长/最多笔数与账本；`universe` 只 4 个 macro 覆盖品种。当前目标 `profitPct:999/lossPct:999/hours:168/maxTrades:99999` 表示约 7 天持续运行、不设小额止盈止损；风控层仍在。
- 独立模拟盘不写主 `paper.json`；主纸面不读独立 `ledger.json` 下单；两套账本不要混用/相加。宏观模拟盘的经验/回放结果不等于主纸面或实盘成绩。
- 实盘路径与纸面同一 `engine=macro`，但未配置密钥/未切 live；**没有真实成交**。主纸面/实盘真实成交未回灌 experience；“实盘反馈闭环已完成”不成立。

## 8. 验证与复现（截至 2026-12-18 07:0xZ；UTC 时间）

- 1.0.57 已于 07:04Z 发布为 latest；1.0.56→1.0.57 应用内更新已实测（07:05:30–07:05:41 下载 100% → 07:05:42 installing → 07:05:52 `updater ready: current=1.0.57`；PID 33504，随后 CDG 重启 38268；CUDA/health/7 天 live 未中断）。资产/哈希见 [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)。
- 主纸面：07:06:30Z 启动，`runId=8c2c4dfb-d119-4b9f-adf8-55439c1a8dd9`、`status=running`、equity 100,000、无仓无交易；07:07:17 tick `engine=macro`、signals=0；下一 live 边界 08:00Z，主纸面下一 tick 起使用（实际结果以 state 为准）。
- 独立 loop：pid 12580、running、ticks 48+、`lastError=null`、deploy `ys-macro-ft-20261218-064452`；当前 warmup 656/656/96、eq 99,691.57（−0.31%）、acc 56.10%、hc 57.76%@17.68%（116）、经验 656。
- 测试（lead 口径，以最终测试/CI 为准）：`tests/yuanxi-macro-engine.test.mjs` 7/7、`yuanxi-ui.test.mjs` 27/27、`yuanxi-scripts` 6/6、`yuanxi-macro-platform` 12/12、key suite 68/68；全量非 UI yuanxi 118/118；全量 Node 约 455/454 pass/1 fail（1 个旧 Windows symlink 环境失败；最终以 lead 最终全量/CI 为准）；macro Python 20/20（macro 10 + live 10）。bundle `client.js` `--check` up to date。
- 复现/检查：`node scripts/yuanshi-macro-train.mjs status|live-status`；`python tools/yuanshi_macro/live.py status --json`；`GET /d01/api/yuanxi/status` 看 `engine=macro`、macro 覆盖与 signals；看 `state/paper.json`、`state/yuanxi/macro/live/{forecasts,outcomes,ledger}`。1.0.56 事故与修复见 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)。
- 1.0.57 的安装包/更新与限制见 [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)；发版流程见 [RELEASING.md](RELEASING.md)；无 GPU/CPU/回退见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。
