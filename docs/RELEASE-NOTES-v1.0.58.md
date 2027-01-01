# D-01 Cockpit v1.0.58

2026-12-18 · Windows x64 安装版（应用内更新）

本版加入**全量模型 v2（YUANSHI-All，341 维 / 440,354 参数 / 133 维中国术数·历法特征）**并把它部署为当前 `engine=macro` 模型；模型版本区支持**手动部署 / 回退到旧版本**（按版本自动切换阈值，下一边界生效）；修复“无 live/低置信/版本切换”被误显为错误的问题；设置里加元始入口；行情页/驾驶舱不再显示 `v3.8.4`。**65% 仍未达到。** 发布时（08:26Z）实盘尚未启用；**用户于 16:35Z 配置 OKX 实盘密钥后，已切实盘，见下方「实盘启用」；下文中 08:26Z 的“主纸面/实盘未启用”是切换前状态。**

## 2026-12-18 16:35Z 实盘启用（用户配置 OKX 密钥后）

- 用户在 设置→交易所 填入 OKX API（KEY 尾号见 UI 掩码 `06e9••••15f9`；**不要把密钥写入仓库/日志/聊天**）。`venue/test` 实测：`ok=true, env=live, simulated=false`，**OKX 实盘账户权益 5.9788 USDT、可用 5.9860 USDT、0 持仓**；随后 `venue/positions` 仍为 0。
- 启用前已备份：`C:\deepseek-harness\pre-live-20261218`（config/paper/session）。**主纸面**（runId `8c2c4dfb…`，100,000 U、0 仓、0 交易）于 16:35Z 手动停止（review 0 trades；100,000→100,000），未发生任何成交；它被实盘会话替换。
- 配置：`capital.source='venue'`（按 OKX 实际权益 5.98 U 计算仓位，**不使用 100,000 纸面本金**）；`trading.mode='live'`, `liveEnabled=true`, `venue='okx'`, `okx.simulated=false`, `shadow=false`；`engine=macro`、`timeframe=4h`、`universe=BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT`；`margin.mode=isolated, leverage=2`（未改杠杆）；risk negative 仍 derisk/2.5% drawdown 等。
- **实盘会话已启动并运行**：`runId=47df0075-1b3c-416f-9c9d-9163cf1962a8`、`status=running`、`baselineEquity=5.98`、goals `{profitPct:999, lossPct:50, hours:168, maxTrades:99999}`（7 天；-50% 止损上限；**这是真实账户，风险由用户承担**）；约 16:35:56Z 启动；`venueInfo={live:true, mode:'live', liveEnabled:true, simulated:false, shadow:false, configured:true}`；首 tick 后 `reconcile.ok=true`、`recovery.blocked=false`、`paper equity=5.98`、0 仓/0 订单/0 交易；`orderCount=0`。
- **截至 16:37Z 没有真实订单**：当前 full 新 run（08:25:39Z 起）的 live 预测要到 **12:00Z（本地 20:00，grace→约 12:03Z）** 才生成；主引擎只在 full 高置信（`|p−0.5| ≥ 0.20618413`）时开仓。下一 20:00 边界是否高置信、是否真实下单/成交，以 state/OKX 为准；本文不提前写成已成交/已盈利。
- **小账户现实提醒**：OKX 权益约 **5.98 USDT**，2x 杠杆；OKX 最小合约名义约 BTC 4.46 U、ETH 1.43 U、SOL 0.55 U、BNB 4.32 U（按当时价格；`ctVal/minSz` 实查）。D-01 按实际权益与风险预算分配，**BTC/BNB 可能因低于最小下单量被跳过/拒单**，ETH/SOL 更可能满足；部分订单也可能因保证金/风控被跳过。要四个品种都可交易需入金或调整风险/杠杆（**不建议盲目加杠杆**）；当前账户最大损失以账户余额为限，但仍可能亏损全部 5.98 U。
- 实盘状态截图：`docs/demo/27-live-okx-session.png`（实盘·运行中、OKX 权益 5.98、0 持仓、168h、-50% 上限）、`28-live-yuanxi-full.png`（全量模型 active + 实盘顶栏）；`26-forecast-waiting-neutral.png`（等待 live 预测灰显）。**实盘真实成交、滑点、手续费仍未回灌 experience**；微调仍由独立 loop 的同信号 1-bar 结果驱动；65% 未达、不保证盈利。

## 安装与更新

- **已装 1.0.57**：标题栏更新 pill「发现新版本 v1.0.58 · 点击更新」→ 下载 → 自动重启。已实测：08:24:51 executing → 08:25:01 `updater ready: current=1.0.58`；已安装 1.0.58；随后 CDP 重启 PID 26588；`/health` 为 cuda；7 天 loop 与主纸面继续运行。
- **已装 1.0.56/1.0.55/1.0.54/1.0.53**：同一更新通道可到 1.0.58（包含 1.0.57 的 `engine=macro`、1.0.56 的元始训练室/模拟盘、1.0.55 的版本清理、1.0.54 的 `engine=yuanshi`/回退/无 GPU 提示）。
- **新装**：从 [v1.0.58 Release](https://github.com/AeolusJack/d01-cockpit-quant/releases/tag/v1.0.58) 下载 `D-01-Cockpit-Setup-1.0.58.exe`（桌面/「下载」已放最终 1.0.58，旧 1.0.57 从这两处移除）；按用户安装，无需管理员。`v1.0.57` Release 保留供手动重装。
- **Release 资产**（当前 latest，非 draft、非 prerelease；已上传三安装资产 + 文档/截图/描述（截图 21–28；Release latest））：

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.58.exe` | 115,531,955 | `7F7289A0FF1BCF2F1A39F403A47AC75A3FA43C3FB14EC8320F038DF939B2DDC4` |
| `D-01-Cockpit-Setup-1.0.58.exe.blockmap` | 121,343 | `27C398FA2F1453925C97474EBEF690F21230C43A4E1C959B3DC3994CB5ACA29B` |
| `latest.yml` | 356 | `44B0EB56774719AE9753C93DBD2DE736AF26C56B9EEDBF9C0E572764061A038D` |

`latest.yml`：`version: 1.0.58`、`size: 115531955`、`releaseDate: 2026-12-18T08:22:20.205Z`、`sha512: isW6X2zmVX7fQYvnTBlOy5qHPmuHRhOf0C9xLTaZpzdcVPQFnWSnepFGn9G/Ts16mho59fsTSgGS3KXI5b2k2A==`、`path: D-01-Cockpit-Setup-1.0.58.exe`。

## 本版改动

**全量模型 v2（YUANSHI-All）与当前部署**

- 新 `tools/yuanshi_macro/chinese.py`：133 维确定性术数/历法特征（`cn_bazi 41`、`cn_liuren 26`、`cn_meihua 18`、`cn_ziwei 25`、`cn_qimen 8`、`cn_almanac 15`）；仅时间戳→北京时间，纯 Python/numpy、无网络；农历/节气内嵌表 2022-12..2029-02。**六壬/梅花/紫微/奇门/八字为文档化简化算法，不是完整命理排盘；术数无科学证据，仅作为日历/周期先验并做 no-cn 消融。**
- 输入 **341 维** = base 动态 102 + 上下文 45（1h/4h/8h/12h/24h × r1/r4/r12/r24/vol24/range/trend/vol_ratio + mask）+ 衍生品 17（Binance OI/多空账户比/top 多空持仓比/taker 买卖比 + Deribit DVOL BTC/ETH，D-1 ffill，含 mask）+ 额外宏观 30（^FVX/^TYX/HYG/UUP/EEM/IWM/XLF/XLK/GLD/SLV × ret1d/z60/mask）+ 术数 133；静态 14 不计入动态 327。`full-no-cn` 输入 208；`base` 116。DVOL 的 BNB/SOL 未抓到（0+mask，`sourcesUnavailable`）。
- `--model-size full`：CNN 128→128→160 + MLP 384→192 → **440,354 参数**（base 137,122；no-cn 389,282）；`--feature-set base|full|full-no-cn|no-cn`、`--model-size base|full`、`--no-chinese`。full checkpoint 可被 `live.py` 自动识别（从 ckpt 读 featureSet/modelSize）；base ckpt 兼容；`live.py smoke --state-dir d01-quant-full` exit 0 / 17.2s / CUDA / 4 profile 出预测。
- **真实对照**（同一数据 2026-12-18 快照、4h/8h/12h/24h、3 seeds、epochs 80/patience 10/min-epochs 15、RTX 4060 Ti、早停）：

| run | version | 输入/参数 | 耗时/epochs | test acc | netMean | hc20@cov（n） | hc10 | hc30 |
| --- | --- | --- | --- | ---: | ---: | --- | --- | --- |
| base | `ys-macro-20261218-081633` | 116 / 137,122 | 53.6s / 56 | 0.51155 | −0.002140 | 0.5446@22.39%（1,357） | 0.5442@11.95% | 0.5362@32.4% |
| no-cn | `ys-macro-20261218-081457` | 208 / 389,282 | 91.9s / 82 | 0.50875 | −0.002243 | 0.5258@24.95%（1,512） | 0.5551@12.87% | 0.5179@36.8% |
| **full** | **`ys-macro-20261218-081830`** | **341 / 440,354** | **89.5s / 58** | **0.51931** | **−0.001864** | 0.5410@28.80%（1,745） | **0.5649@15.63%（947）** | 0.5333@39.85% |

  full 逐 profile test：4h 0.5303、8h 0.5191、12h 0.5123、24h 0.4710；base：4h 0.5061、8h 0.5191、12h 0.5291、24h 0.4879。**65% 未达到**（overall 最高 0.5193；hc20 最高仍是 base 0.5446；hc10 最高 0.5649=full）；netMean 全负、低于 alwaysDown。**full 不是全面优**：overall/netMean/hc10/高置信覆盖（hc20 28.8% vs 22.4%）更好，但 hc20/hc30 base 略高、24h full 更弱、train .881 过拟合更重、参数 3.2×。no-cn 三项低于 full 只说明本组对照里术数块+容量有增量，**不能证明玄学有效**；单次 3-seed、早停轮数少，需复验。首轮 full `081120` 因黄历 4 个边界值 bug 废弃，修 `chinese.py` 后重训得 `081830`。详见 [YUANSHI-ALL.md](YUANSHI-ALL.md)。

**手动部署 / 回退（真实已测）**

- 模型版本区宏观组现有 4 个：`ys-macro-20261218-081830`（full，active·当前部署）、`ys-macro-20261217-191405`（base baseline archived）、`ys-macro-ft-20261218-064452`（base 微调 archived）、`ys-macro-ft-20261217-191516`（base 微调 archived）；统一组 3 个。full 行显示 `全量模型 v2 · 含中国术数`、`341 维 · 440,354 参数`、阈值 `|p−0.5| ≥ 0.2062`、指标 `overall 51.9% · hc20 54.1%@28.8% · tier10 56.5%@15.6% · net −18.6 bp`。
- 每个 archived 宏观版本有 **部署 / 回退到此版本** 按钮（active 行无）；调用 `POST /d01/api/yuanxi/macro/deploy`（`{active:true, version, days:7, startLive:true, threshold:<该版本阈值>}`）；成功提示“已部署/回退到 <version>：主引擎下一 tick 使用；7 天 loop 下一 live 边界用新版本（已运行时不重启）”。CLI：`node scripts/yuanshi-macro-train.mjs deploy --version <version>`。**没有单独的 rollback 路由**——回退就是 deploy 旧版本。
- 阈值按版本 sidecar `models/<version>.json` 自动切换：full `0.20618413`；base/ft `0.1928419`；显式 `threshold` 优先；未知版本 → `unknown_version` 不写 deploy；保留 `thresholdTier` 等。
- 生效：deploy 只改 `deploy.json` → **主引擎下一 tick 使用**；运行中 loop 不重启（同 pid/argv）；切版本后当前 slot 旧版本 live 行被忽略（`version_mismatch`，灰显、不新开、`flatten`）；**新版本从下一个 UTC 4h/8h/12h/24h 边界+grace 生效**。loop 已停时 `startLive:true` 启动、`false` 只部署。
- 真实操作：`ft-064452` → deploy `ft-191516`（`previousVersion=ft-064452, changed:true, already_running:true, pid 12580 不变, threshold=0.1928419`）→ deploy `081830`（`previousVersion=ft-191516, changed:true, already_running:true, pid 12580 不变, threshold=0.20618413, active full`）。两次都没有因 deploy 重启 loop；之后因 full 需要新 `live.py` 代码，lead 手动 stop+start loop（不是 deploy 行为）。**旧 loop 是 base 代码进程，不能仅靠 deploy 加载 full 新特征。**截图 `docs/demo/23-macro-full-rollback.png`（lead 随后落盘）。

**当前运行状态（2026-12-18 08:26Z 左右）**

- 部署 full：`deploy.json` active=true、version `ys-macro-20261218-081830`、modelPath `models/ys-macro-20261218-081830.pt`、threshold **0.20618413**、profiles `4h/8h/12h/24h`、tier 20。
- loop 重启：旧 loop（pid 12580，base 代码）08:25:37Z 优雅停止（`stop.ok`/`stopped true`/`forced false`）；**新 run 08:25:39Z → ends 2026-12-25T08:25:39Z（本地 12-25 16:25），pid 42032**、`state=running`、`lastError=null`、nextTick `12:03:00Z`；新 `live.py` 识别 full ckpt；`evolution.json` 保留 accepted 2/rejected 1（3 轮）；新 warmup 经验 656。
- **新 run warmup（历史回放，且 full 模型训练时见过其中部分段，非干净未来样本外！）**：656 forecasts/outcomes、176 trades、equity 100,000 → **100,886.86（+0.89%）**、overall **59.15%**、高置信 **66.39% @ 实际覆盖 36.74%（241 条）**、exp 656、liveF=0/liveO=0。**不能写成“65% 达标/未来准确率/稳定盈利”。** 下一 live 4h/8h 边界 **12:00Z（本地 20:00，grace→约 12:03Z）**。
- **主纸面**：仍 running（`runId=8c2c4dfb-d119-4b9f-adf8-55439c1a8dd9`、goals 999/999/168h/99999、start ~07:06:30Z）；截至 08:26Z paper=100,000、0 仓/0 trades/0 opens。**08:00Z 第一次真实 live（base ft 模型）**：08:03:22Z 写入 8 条（4h/8h 各 4 品种，prob .344–.418、confidence .082–.156），**全部低于阈值 0.1928419 → highConf 0/traded 0，主纸面未开仓（不是故障，未强开）**。full 新 run 的 08:00Z slot 无 live 行 → 当前 forecasts `no_forecast`（灰显）；下一 20:00 本地/12:00Z 边界起 full 用阈值 .20618413 生成 live，是否高置信/是否开仓未知，以 state 为准。
- 实盘仍未启用：`trading.mode=paper`、`liveEnabled=false`、OKX/Binance 无密钥、`okx.simulated=true`、Binance testnet；同一 `engine=macro` 实盘路径已接；**没有真实下单/真实盈亏**。要实盘需用户在 设置→交易所 填 OKX API（交易权限、勿提现）/Binance、关模拟盘、启用实盘并切 `mode=live`；lead 之后验 venue/对账/最小单。不能写“已实盘/已用真钱/已赚钱”。

**界面与 bug 修复**

- **设置入口**：全局设置页（`BundleSettings`，DSH settings slot）新增「元始模型 / 元始训练室」区块 + 「打开元始」按钮（`data-open-yuanxi`）；点击写 `view=yuanxi` 并 dispatch `d01-suite:open-yuanxi`/`d01:view`，主面板切元始。说明“模型版本、手动部署/回退、7 天宏观模拟盘与自进化；主引擎 engine=macro 的主纸面/实盘；元始主菜单已在顶部导航”。UI 测试 32/32；**未做实际设置页截图**（测试覆盖）。
- **`v3.8.4` 清理**：`packages/market-radar/client.js` 的 header `VersionChip` 已移除（行情页 + 驾驶舱双屏共用该 panel → 两处都不再显示 bundle 版本 3.8.4）；顶栏应用版本 pill（`v1.0.58 · 已是最新`）保留。实测行情/驾驶舱 DOM 文本 `3.8.4` 出现 0 次；root `package.json` 内部 bundle 版本仍 3.8.4（不显示、不对用户称版本号）。截图 `docs/demo/24-market-no-v384.png`、`25-cockpit-no-v384.png`（lead 随后落盘）。
- **低置信/无 live 不再红字“错误”**：`no_forecast`/`no_live_forecast` → 「等待 live 预测」（灰）；`low_confidence` → 「低置信 · 不交易」（灰）；`awaiting_live` → 「等待 live」；`version_mismatch` → 「版本切换中 · 等待下一边界」；`deploy_inactive` → 「未上线」；只有真实 error 才红。08:00Z 首次 live 8 条全非高置信即按此显示，不是故障。
- 其它：切版本阈值/loader 按 sidecar，不再沿用旧阈值；full ckpt 自动识别 featureSet/modelSize，旧 base ckpt 兼容；chinese 黄历 4 处边界值已修并重训；v3.8.4 去重；设置入口。

**1.0.57 的内容继续保留**：`engine=macro` 主引擎（只吃 `source='live'` 高置信宏观 live 预测；warmup 不进主交易信号；覆盖 BTC/ETH/SOL/BNB）、主纸面已切 macro、模型版本区宏观组；1.0.56 的训练室/模拟盘；1.0.55 的版本徽标清理；1.0.54 的 `engine=yuanshi`/回退/无 GPU 提示。

**文档**：新增 [YUANSHI-ALL.md](YUANSHI-ALL.md)、[RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)；更新 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)、[YUANSHI-MACRO.md](YUANSHI-MACRO.md)、[YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)、[YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)、[YUANSHI-DEMO.md](YUANSHI-DEMO.md)、[INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)、[RELEASING.md](RELEASING.md)、[RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)、README/README.en、CHANGELOG；未改 `WINDOWS-APP.md`（desktop-dev 负责，仍是 1.0.56 时期内容）。

## 验证

- **1.0.57 → 1.0.58 应用内更新（已实测）**：08:24:51 executing → 08:25:01 `updater ready: current=1.0.58`；安装 1.0.58；lead 用 CDP 重启 PID 26588；`/health` cuda；7 天 loop/主纸面继续。
- 测试（lead 口径，以最终测试/CI 为准）：macro Python **30/30**（`test_chinese.py` 10 + 旧 20）；全量 Node **467/466 pass/1 fail**（旧 Windows symlink 环境）；YUANSHI UI **32/32**；macro-engine **10/10**；macro-platform **15/15**；scripts 6/6；quant-toolbar **2/2**；CI 以 lead 最新推送（`3d5fd54`/`b50492e` 等）为准。
- 实机核对：手动 deploy `ft-064452 → ft-191516 → full 081830`（pid 12580 不变、阈值 .1928419→.20618413）；旧 loop 08:25:37Z 停、新 run 08:25:39Z pid 42032；新 warmup 656/176/100,886.86/59.15%/66.39%@36.74%（241）；主纸面 08:26Z 100,000/0 trades；08:00Z 首 live 8 条全部非高置信。均见 `state/` 与截图 23–25（lead 随后落盘）。

## 已知限制

- **65% 未达到**；full overall 0.5193、hc10 最高 0.5649、hc20 最高仍是 base 0.5446；netMean 全负、低于 alwaysDown；warmup 含训练见过段、不能当未来成绩；7 天最终未知；不保证盈利/越用越强。
- **full 不是全面优**：hc20/hc30 base 略高、24h full 更弱（0.4710）、train .881 过拟合更重、参数 3.2×、训练更久（89.5s vs 53.6s）；单次 3-seed/早停轮数少，噪声大，需多 seed/多窗口复验。
- **术数特征无科学证据**；六壬/梅花/紫微/奇门/八字为简化算法、不是完整排盘；no-cn 差异不能单独归因于术数；历法表到 2029-02；不能宣称“玄学有效”。
- **实盘仍未启用**：无交易所密钥、`trading.mode=paper`、无真实下单/真实盈亏；主纸面 0 交易，08:00Z 首次 live 全非高置信；下一 12:00Z full 是否产生高置信信号/开仓未知。`WINDOWS-APP.md` 仍为 1.0.56 内容（未改）；主纸面/实盘真实成交、滑点、手续费未回灌 experience。
- 数据限制：DVOL BNB/SOL 未抓到（0+mask）；额外 Yahoo 10 资产约 2 年日线；OI/多空/taker 以 Binance 可得为准；衍生品/额外宏观 D-1 ffill。
- full 需要新 `live.py` 才能 live/warmup；运行中 deploy 不重启 loop；新版本下一边界+grace 生效；旧 slot 旧版本行被忽略；新 run 重置 live 账本并重新 warmup（evolution 保留）；7 天后需重新上线/启动；进程不保活。
- 未签名、不内嵌 Python/torch；macOS 无 1.0.58 安装版；GPU 只在 RTX 4060 Ti + `torch 2.6.0+cu124` 验证；不支持应用内降级/同版本替换；模型结果不构成投资建议。

## 相关文档

- [YUANSHI-ALL.md](YUANSHI-ALL.md) · [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) · [YUANSHI-MACRO.md](YUANSHI-MACRO.md) · [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md) · [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)
- [RELEASING.md](RELEASING.md) · [WINDOWS-APP.md](WINDOWS-APP.md) · [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md) · [YUANSHI-DEMO.md](YUANSHI-DEMO.md) · [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)
- Project-YUANSHI：[tools/yuanshi_macro/README.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/tools/yuanshi_macro/README.md) · [data/yuanxi-macro/RESULTS.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/RESULTS.md)
