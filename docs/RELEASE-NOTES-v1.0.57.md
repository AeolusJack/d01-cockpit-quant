# D-01 Cockpit v1.0.57

2026-12-18 · Windows x64 安装版（应用内更新）

本版把元始宏观模型接成 D-01 的主引擎 **`engine=macro`**：`engine=macro` 时主 D-01 的纸面/实盘路径使用 `state/yuanxi/macro/deploy.json` 指向的宏观模型；元始页模型版本区同时显示统一模型与宏观模型。**当前主 D-01 纸面已切到 macro 并运行（4h、4 品种、paper、100,000）；实盘尚未启用（没有交易所密钥、`trading.mode=paper`、没有真实下单）。** 65% 目标仍未达到，warmup 是历史回放，7 天最终结果未知；不保证盈利。

## 安装与更新

- **已装 1.0.56**：点标题栏更新「发现新版本 v1.0.57 · 点击更新」→ 下载 → 自动重启。已实测：07:05:30–07:05:41 下载 100% → 07:05:42 进入安装 → 07:05:52 `updater ready: current=1.0.57`；新进程 PID 33504，随后 lead 用 CDG 重启为 PID 38268；CUDA、`/health` 与 7 天 live 进程未中断。
- **已装 1.0.55/1.0.54/1.0.53**：同一更新通道可到 1.0.57（包含 1.0.56 的元始训练室/上线与 7 天模拟盘、1.0.55 的版本徽标清理、1.0.54 的 `engine=yuanshi`/运行回退/无 GPU 提示）。
- **新装**：从 [v1.0.57 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.57) 下载 `D-01-Cockpit-Setup-1.0.57.exe`（桌面/「下载」已放最终 1.0.57，旧 1.0.56 从这两处移除）；按用户安装，无需管理员。`v1.0.56` Release 保留供手动重装。
- **Release 资产**（当前 latest，非 draft、非 prerelease；文档/截图由 lead 随后补）：

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.57.exe` | 115,505,805 | `C4BA2B6C3B4F5F6DA45AFFC070F8C6458DEC4AE624A7A1F07725D3AB85850E8A` |
| `D-01-Cockpit-Setup-1.0.57.exe.blockmap` | 121,356 | `EBABEA31BEF9BC58502A92CFDCD4510688D6D5E2C543BC77576A8E238728193D` |
| `latest.yml` | 356 | `0E1844B97729CC00256809BED072DDECECE6F040F218A4263826D1A5E79425FF` |

`latest.yml`：`version: 1.0.57`、`size: 115505805`、`releaseDate: 2026-12-18T07:04:09.139Z`、`sha512: V1vgO5J8PzXKbsJgYPHgt0JNJtDKlbK6MXopGwcgqQI79JuWXorX7LddsPy19xtDSUg6JAVPW2+rRTmM39xCMQ==`、`path: D-01-Cockpit-Setup-1.0.57.exe`。

## 本版改动

**主引擎 `engine=macro`**

- `packages/d01-quant/quant/yuanxi/macro.js`：`prepareMacro`、`macroStatusView`、`macroModelsForStatus`、`macroTargets`、`macroPaths`。只读 `<状态根>/state/yuanxi/macro/{deploy.json,report.json,live/forecasts.jsonl,live/status.json,models}`；**只吃 `source='live'` 的宏观 live 预测，warmup 永不进主交易信号**。
- 只覆盖 BTC/ETH/SOL/BNB；仅当 `highConf===true` 且 `confidence>=deploy.threshold`（当前 0.1928419）、`deploy.active===true` 时生成 trade signal；`size=sign×clamp(0.30+0.60×confidence,0.30,0.60)`、`conviction=convictionFromSize`、`net=±conviction`、`modelNet=±2×confidence`、`modelVersion=forecast.version`、`predictionId=macro_${tf}_${slot}_${symbol}`；主引擎 `entryMs=slot`，宏观预测 `entryMs=slot−1ms`，`validUntilMs=slot+span+grace`。
- 无 live/非高置信 → covered 4 个品种、无 signal；`stalePolicy=flatten` 不续用旧信号；当前 `autoFallback=false`、`fallbackEngine=flat`（不会自动用 `rules` 当无信号）；`engine=macro` 与 `rules` 一样不启动/不要求 yuanxi_service、不训练/不刷新模型服务。
- `provider.js` `normalizeYuanxiEngine` 支持 `macro`；`prepareYuanxi`/`yuanxiStatus` 增加 macro 分支；`manual refresh`/`start training`/`promote`/`reject` 对 macro 结构化拒绝（宏观版本由 deploy/微调门控管理）；`index.js` 的 config `engine` 允许 `macro`；UI 引擎下拉/标签加 `macro`。
- 脚本：`start-yuanshi-paper.ps1` 的 `-Engine` 加 `macro`（仍保留 UTF-8 BOM；仍拒绝 `trading.mode=live`；实盘走 app 原流程，同一 `engine=macro` 自动生效）；`yuanshi-control.mjs --engine macro` 分支不训练/不刷新/不启动 yuanxi_service；`yuanshi-paper-runner.mjs` macro tick 20s；`.sh` 透传。

**模型版本区：统一 + 宏观两组**

- 之前元始页只显示 unified registry 的 3 个 `ys-unified-*`；1.0.57 起 `yuanxi.models`/`macroModels` 同时包含宏观版本，`kind:'macro'`，标题“宏观研究模型 · 主引擎当前部署”。当前宏观组：`ys-macro-ft-20261218-064452`（active·当前部署）、`ys-macro-20261217-191405`（baseline archived）、`ys-macro-ft-20261217-191516`（archived）；显示父版本/创建时间/profiles/门控。**没有统一的晋升/回退/拒绝按钮**；`engine=macro` 时统一效果卡隐藏，统一模型列表（3 个）仍显示。
- 统一模型 `ys-unified-20261217-171257` 仍是 unified active（171127/171221 archived）；但当前主 config 已不在 `yuanshi`（见下），主引擎使用 deploy 指向的宏观模型。切回 `engine=yuanshi` 时 171257 仍可用。截图 `docs/demo/21-macro-main-engine-models.png`；`22-macro-main-paper-running.png`。

**当前运行状态（2026-12-18 07:06Z 左右）**

- 主 D-01 纸面已切到 macro 并运行：config `enabled=true`、`engine:'macro'`、`timeframe:'4h'`、`horizonBars:1`、`mode:'primary'`、`autoFallback:false`、`fallbackEngine:'flat'`、`stalePolicy:'flatten'`；`universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]`（只 4 个 macro 覆盖品种）；`capital.source='manual'`、`manualUsd=100000`、`useFraction=1`；`trading.mode=paper`。
- 主 paper 已 reset 为 100,000、无仓无交易；旧 paper 备份 `C:\deepseek-harness\pre-macro-main-20261218`；session `runId=8c2c4dfb-d119-4b9f-adf8-55439c1a8dd9`、`status=running`；goals `{profitPct:999, lossPct:999, hours:168, maxTrades:99999}`（约持续 7 天、不设小额止盈止损；risk 层仍在）；start 约 07:06:30Z、ends 约 2026-12-25T07:06Z（本地 15:06）。07:07:17 tick `engine:'macro'`、signals 0；snapshot `yuanxi.engine=macro`、覆盖 4、`fallback:no_valid_forecast`。**这是纸面，不是实盘。**
- **08:00Z 首个真实 live 边界已发生（08:03:22Z 写入）**：4h/8h 各 4 条，共 **8 条 live forecasts**；prob：4h `BNB .418 / BTC .404 / SOL .414 / ETH .391`，8h `BNB .402 / BTC .370 / SOL .391 / ETH .344`，confidence `.082–.156`，**全部 < 阈值 0.1928419 → highConf=0、traded=0**；loop `liveForecasts=8, liveOutcomes=0, pending=8`，4h 约 12:00Z 结算、8h 约 16:00Z。**没有 `no bar row yet` / refresh 错误**（`lastError=null`），1ms 边界修复经真实边界验证。主 adapter 读到 `liveForecasts=664`、`slotLiveForecasts` 8 条、`validSignals=0`；主纸面 08:04Z tick `engine=macro`、covered 4、`valid=false`、signals=0、**trades=0 / opens=0**（按设计只做高置信，未强开；不是故障）。下一 4h/8h 边界 `2026-12-18T12:00Z`（本地 20:00）；是否出现高置信与交易以当时 state 为准。
- 独立元始宏观模拟盘 7 天 loop 仍在跑：pid 12580、`state=running`、ticks 40+/48、`lastError=null`、deploy `ys-macro-ft-20261218-064452`；当前快照 warmup 656/656/96 trades、equity 99,691.57（−0.31%）、acc 56.10%、hc 57.76%@17.68%（116）、经验 656；下一 live 边界 08:00Z。1.0.56 首轮 run 为 656/656/149、93,410.26（−6.59%）与首轮微调 `191405→ft-191516`；后因 live 边界 1ms 问题于 06:44:22Z 修复重启新 run（ends 2026-12-25T06:44:22Z），详见 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)。
- **微调与生效**：loop 在 4h/8h/12h/24h 边界预测、结算、累积 experience，自动/手动门控微调；晋升时 `deploy.version/modelPath` 更新，主引擎每次 tick 重读 deploy+forecasts → **新版本下一 tick 生效**（当前 ft-064452；ft-191516/191405 历史）。门控 holdout ≤128 条，accepted ≠ 实盘更强，不保证越用越强。主纸面/实盘真实成交、滑点、手续费未单独回灌 experience（当前经验是独立 loop 同信号固定 1-bar 结果；主纸面按 D-01 风控/退出管理，可能不同）——下一步，未完成。

**实盘：已接同一 `engine=macro`，但目前没有真实下单**

- 同一 `engine=macro` adapter/风控/执行路径在 `trading.mode=live` 时生效；但当前 `trading.mode=paper`、`config.trading.okx` 无 apiKey/secret/passphrase、`okx.simulated=true`、`liveEnabled=false`；`binance` 无 key、`testnet=true`。**没有任何真实订单/真实盈亏**；不能写成“已实盘/已用真钱/实盘已启用”。
- 要真实下单：设置 → 交易所 填 OKX API（交易权限、不要提现；或 Binance），关闭模拟盘、启用实盘并切 `trading.mode=live`；venue/对账/最小下单由 lead 之后验证。建议先用主纸面、小仓、保留 risk；不保证盈利，风险由用户承担。

**1.0.56 的内容继续保留**：元始训练室「上线与 7 天模拟盘」、门控微调、量化页 `v3.8.4` 版本徽标移除；1.0.55 版本徽标清理、1.0.54 的 `engine=yuanshi`/回退/无 GPU 提示继续有效。

**文档**：新增 [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)；重写 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)（1.0.57 主引擎/模型版本/主纸面/实盘未启用/独立 loop/反馈边界）；README/README.en、CHANGELOG、QUICKSTART、UNIFIED、YUANSHI-MACRO、YUANSHI-DEMO、RELEASING、RUNTIME 与 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md) 顶部说明同步；未改 `WINDOWS-APP.md`（desktop-dev 负责，仍是 1.0.56 时期内容）。

## 验证

- **1.0.56 → 1.0.57 应用内更新（已实测）**：07:05:30–07:05:41 下载 100% → 07:05:42 installing → 07:05:52 `updater ready: current=1.0.57`；新 PID 33504，随后 CDG 重启 38268；CUDA、`/health`、7 天 live 未中断。
- 测试（lead 口径，以最终测试/CI 为准）：`tests/yuanxi-macro-engine.test.mjs` 7/7、`tests/yuanxi-ui.test.mjs` 27/27、`yuanxi-scripts` 6/6、`yuanxi-macro-platform` 12/12、key suite 68/68；全量非 UI yuanxi 118/118；全量 Node 约 **455/454 pass/1 fail**（1 个旧 Windows symlink 环境失败；最终以 lead 最终全量/CI 为准）；macro Python 20/20（macro 10 + live 10）；`client.js` bundle `--check` up to date（901,648 字节 / 851,163 chars）。
- 真实状态：主纸面 100,000 无仓、07:07:17 tick signals 0；独立 loop pid 12580 / ticks 48+ / eq 99,691.57 / acc 56.10% / hc 57.76%@17.68%（116）；均见 `state/` 与 `data/yuanxi-macro/LIVE.md`；截图 21、22。

## 已知限制

- **仍不是已实盘**：没有交易所密钥、`trading.mode=paper`；宏观模型在真实下单/venue/对账/最小下单上未验证。当前“接入主引擎”只证明主纸面已切到 macro 并运行；不能声称实盘已启用或已赚钱。
- **65% 未达到**：baseline `ys-macro-20261217-191405` overall 51.72%、hc20 54.78%@21.4%、hc10 55.81%@10.2%、4h hc 58.6%@13.5%；全 run overall 0.492–0.524、hc20 0.485–0.571、hc10 最高 0.586；netMean 全负、低于 alwaysDown；warmup/当前模拟为负收益；7 天最终未知。**不要写“65% 已达成/稳定盈利/越用越强已实现”。**
- 高置信阈值 0.1928419（val 20% 档）；独立 loop warmup 实际覆盖 17.68%（新 run）/31.10%（首轮）等与目标 20% 不同——读 hc 必须带 coverage/samples。主引擎只吃 `source='live'` 且 `highConf && confidence>=threshold`；warmup 永不进主交易信号。
- 独立 loop 与主 D-01 是两本账：独立模拟盘 `state/yuanxi/macro/live/ledger.json` vs 主纸面 `state/paper.json`；不要混用/相加。主纸面已 reset；旧 paper 备份在 `C:\deepseek-harness\pre-macro-main-20261218`。
- 微调 holdout 仅 ≤128 条；`accepted ≠ 实盘更强`；自动条件（outcomes≥24、新增≥24、间隔≥10min）不保证 7 天内多少轮；主纸面/实盘真实成交、滑点、手续费未回灌 experience（当前经验为独立 loop 同信号固定 1-bar 结果）——下一步。
- 进程不保活：独立 loop 休眠/重启/被杀不会自动恢复；`endsAt` → `done`，7 天后需重新上线/启动；新 run 重置本轮 live 账本并重新 warmup（evolution 保留）；中断 pending 不续跑；`deploy.active=false` → paused（不新开仓、pending 仍结算、不退出）。
- 数据/模型限制同 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)：不是完整全球新闻/政治库；1h 噪声、24h 小样本；GPU 只在 RTX 4060 Ti + `torch 2.6.0+cu124` 验证。
- 未签名、不内嵌 Python/torch；macOS 无 1.0.57 安装版（DSH/`.sh` + CPU 版 torch）；不支持应用内降级/同版本替换；模型结果不构成投资建议。`WINDOWS-APP.md` 仍为 1.0.56 时期内容，本轮未改（desktop-dev 负责）。

## 相关文档

- [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) · [YUANSHI-MACRO.md](YUANSHI-MACRO.md) · [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) · [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)
- [RELEASING.md](RELEASING.md) · [WINDOWS-APP.md](WINDOWS-APP.md) · [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md) · [YUANSHI-DEMO.md](YUANSHI-DEMO.md) · [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)
- Project-YUANSHI：[data/yuanxi-macro/LIVE.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/LIVE.md) · [tools/yuanshi_macro/README.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/tools/yuanshi_macro/README.md)
