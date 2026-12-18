# YUANSHI-All（全量模型 v2：多周期上下文 + 衍生品 + 额外宏观 + 中国术数特征）

> 2026-12-18 · 桌面 **1.0.58** 起。相关：[YUANSHI-MACRO.md](YUANSHI-MACRO.md) · [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)（部署/回退/7 天 run）· [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)（统一模型）· [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md) · [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。

**一句话：** 全量模型 v2（`full`）是当前特征最全的单个模型：在宏观 base（116 维）上加入统一模型式的多周期上下文（45）、衍生品（17）、额外宏观（30）与中国术数/历法特征（133），输入 **341 维**、**440,354 参数**，仍是一个 1D CNN + MLP、一次训练覆盖 4h/8h/12h/24h。真实对照里它 overall 最高（0.5193）、netMean 最好（−0.001864）、hc10 最高（0.5649@15.6%），但 **65% 未达到**，也不是全面优于 base（hc20/hc30 base 略高、24h full 更弱、过拟合更重）。它是当前 `engine=macro` 部署的模型；**实盘仍未启用（无交易所密钥，paper）**，不保证盈利。

## 1. 为什么做“全量”，以及它和另外两套模型的关系

之前有两套模型：

- **统一模型 `ys-unified-*`**：538 维（456 基础 + 64 上下文 + 8 mask + 10 profile），MLP `538→384→192→3`，三 seed；只用价量、8 个 profile（3m–24h）；存在 unified registry；`engine=yuanshi` 时使用；当前 `ys-unified-20261217-171257` 仍是 unified active。
- **宏观 base**：116 维 CNN（137,122 参数），K 线技术 24 + 加密 11 + 宏观 38 + 政策 12 + 时间/事件 17 + 静态 14；7 天模拟盘与 `ft-*` 微调都是 base 特征；2026-12-17 的 LB 与 1.0.57 部署的 `ft-191516/ft-064452` 属于这一支。

用户要“一个包含全部、全而广”。全量 v2 的做法是：**把 base 全保留，再吸收统一模型式的多周期上下文、更多衍生品/宏观数据和中国术数/历法特征，在宏观训练器里重训一个更大的 CNN**。

- **不是把 unified 的 538 维权重拼进来**：full 没有加载 unified checkpoint；它是 macro 训练器用新输入重新训练的模型。full 的 341 维里含“多周期上下文”这一同类思路（45 维），但接口、特征名、权重与 unified 无关。
- **full 与 base 特征不兼容，不能混用/混微调**：base 模型是 116 维；full 模型是 341 维。full checkpoint 自带 `featureSet`/`modelSize`，`live.py` 自动识别；`ft-191516/ft-064452` 是 base 特征模型，不能拿 full 的经验直接微调它们。`full-no-cn`（208 维）也不是 base；它只在研究对照里出现。
- “包含全部”指 full 是当前**特征最全的单个模型**，不表示它已包含所有可能数据（见限制），更不表示它已达到 65% 或能稳定赚钱。

当前主 config 是 `engine=macro`；1.0.58 部署的是 **full `ys-macro-20261218-081830`**（阈值 `.20618413`）。`ys-unified-20261217-171257` 仍在 unified registry（3 个统一版本）；切回 `engine=yuanshi` 时才由主引擎使用。

## 2. 特征：input 341 = 动态 327 + 静态 14

| 块 | 维数 | 内容 |
| --- | ---: | --- |
| base 动态 | 102 | 技术 24 + 加密 11 + 宏观 19 资产×2（ret1d/z60）38 + 政策 12 + 时间/事件 17 |
| 上下文 | 45 | 1h/4h/8h/12h/24h × 8 特征（r1/r4/r12/r24/vol24/range/trend/vol_ratio）+ 5 mask；仅用 entry 前已收盘 bars |
| 衍生品 | 17 | Binance USD-M 未平仓量（OI）、global 多空账户比、top 多空持仓比、taker 买卖比（1d×2 页）+ Deribit DVOL（BTC/ETH）；D-1 ffill；含 5 个 mask |
| 额外宏观 | 30 | ^FVX、^TYX、HYG、UUP、EEM、IWM、XLF、XLK、GLD、SLV × ret1d/z60/mask |
| 中国术数/历法 | 133 | 六组确定性术数/历法特征（见第 4 节） |
| 静态 | 14 | tf one-hot 8 + log2_horizon + horizon_norm + 品种 one-hot 4 |
| **合计** | **341** | 动态 327 + 静态 14；`full-no-cn` = 208（去掉 133），`base` = 116 |

数据：base 的 Binance perp/spot/funding、Yahoo 19 资产、F&G、稳定币、算力、Federal Register、事件日历，加 10 个额外 Yahoo 日线、Binance OI/多空账户比/top 持仓比/taker 买卖比（4 币）、Deribit DVOL（BTC/ETH）。**DVOL 的 BNB/SOL 未抓到**（0 + mask；`report.sourcesUnavailable` 记录）。4h 3,800 bars/品种、2025-03-25..2026-12-18；8h 1,900；12h 1,300；24h 700；与 base 同一数据快照（2026-12-18）。

因果对齐同 base：bar 收盘 UTC 日 D 只读 ≤ D-1 的已收盘日频数据（宏观/政策/衍生品日频、ffill）；上下文只用 entry 前已收盘的对应周期 bar；z60 只用过去 60 交易日；标准化只用 train 拟合；60/20/20 + purge；test 最后评一次。术数特征只由时间戳（北京时间）确定性计算，不读未来价格/数据。

## 3. 模型、训练与“全量”结果

- `--model-size full`：CNN 128→128→160（GroupNorm+GELU+Dropout，mean/max pool）+ MLP 384→192 → net/up 两头；**440,354 参数**（base 137,122；no-cn 389,282；full 约 3.2× base）。`--feature-set base|full|full-no-cn|no-cn`、`--model-size base|full`、`--no-chinese` 可选；report/ckpt 记录 `featureSet/modelSize/inputDim/featureGroups/chineseSubgroups/featureNames/sourcesUnavailable`。
- 同一训练配置（真实 2026-12-18 快照、4h/8h/12h/24h、3 seeds、epochs 80/patience 10/min-epochs 15、CUDA RTX 4060 Ti、早停）：

| run | version | 输入/参数 | 耗时/epochs | train/val | test acc | netMean | hc20 acc@cov（n） | hc10 | hc30 |
| --- | --- | --- | --- | --- | ---: | ---: | --- | --- | --- |
| base | `ys-macro-20261218-081633` | 116 / 137,122 | 53.6s / 56 | .715/.530 | 0.51155 | −0.002140 | 0.5446@22.39%（1,357） | 0.5442@11.95% | 0.5362@32.4% |
| no-cn | `ys-macro-20261218-081457` | 208 / 389,282 | 91.9s / 82 | .835/.536 | 0.50875 | −0.002243 | 0.5258@24.95%（1,512） | 0.5551@12.87% | 0.5179@36.8% |
| **full（当前部署）** | **`ys-macro-20261218-081830`** | **341 / 440,354** | **89.5s / 58** | .881/.528 | **0.51931** | **−0.001864** | 0.5410@28.80%（1,745） | **0.5649@15.63%（947）** | 0.5333@39.85% |

- full 逐 profile test：4h 0.5303（hc 0.5525@26.5%）、8h 0.5191（0.5642@31.8%）、12h 0.5123（0.5253@29.3%）、24h 0.4710（0.4509@32.3%）。base：4h 0.5061、8h 0.5191、12h 0.5291、24h 0.4879。
- **65% 未达到**：overall 最高 0.5193；hc20 最高 0.5446（base）；hc10 最高 0.5649（full）。所有 run 的 overall 仍在 0.51–0.52；`netMean` 全为负（full −0.001864，base −0.002140，no-cn −0.002243，仍低于 alwaysDown 基线约 −0.00094）。
- **full 不是全面优于 base**：full overall 最高、netMean 最好、hc10 最高、高置信覆盖更宽（hc20 28.8% vs base 22.4%）；但 hc20 base 略高（.5446 vs .5410）、hc30 base 略高、24h full 更弱（.4710 vs .4879）、train .881 过拟合更重、参数 3.2×。
- **no-cn 对照**：三项（overall 0.50875 / hc20 0.5258 / netMean −0.002243）均低于 full，说明**在这组对照里术数块与更大容量有正向增量**；但 full 同时多了 133 维、约 5.1 万参数和不同早停轮数（15/16/27 等到 58/82/56 epoch），**不能把差异全归因于术数**，更不能证明“玄学有效”。单次 3-seed、早停轮数少、噪声大；需多随机种子/多窗口复验。
- 首轮 full `ys-macro-20261218-081120` 因黄历 4 个边界值 bug（节假日当天/月度到期日/三巫日/春节当天应为 0 而给了非 0）被废弃；修 `chinese.py` 后重训得 `081830`。base/no-cn 不含术数，不受该 bug 影响。
- 报告存档：Project-YUANSHI `data/yuanxi-macro/research/full_v2_{base,no_cn,full}_report.json`、`data/yuanxi-macro/RESULTS.md`、`tools/yuanshi_macro/README.md`。

## 4. 中国术数/历法特征（133 维，简化算法，无科学证据）

`tools/yuanshi_macro/chinese.py`：**仅时间戳 → 北京时间**，纯 Python/numpy、无网络；农历/节气使用内嵌表 **2022-12..2029-02**。子组：

| 子组 | 维数 | 内容 | 说明 |
| --- | ---: | --- | --- |
| `cn_bazi` | 41 | 农历/四柱/五行/旬空/纳音/24 节气/建除/月相/节假日等 | 历法/时间先验；不涉及个人命盘 |
| `cn_liuren` | 26 | 月将、四课、三传（贼克→比用→遥克→昴星）、贵人/天将 | **简化排盘**，不是完整大六壬 |
| `cn_meihua` | 18 | 时间起卦的本卦/互卦/变卦、体用生克 | 简化梅花易数 |
| `cn_ziwei` | 25 | 命/身宫、五行局、紫微/天府、14 主星、四化 | **简化紫微斗数**（非完整命盘/流年） |
| `cn_qimen` | 8 | 阴阳遁、局、元、旬首 | 简化奇门（不是完整九宫/八门/九星排盘） |
| `cn_almanac` | 15 | 月度到期、三巫日、BTC 减半、春节、中美节假日等 | 日历效应；修复了 4 个边界值 |

**必须写清的边界：**

- 这些是**确定性的历法/周期先验与算法化特征**，用于检验“时间结构/周期/历法效应”是否带来增量；**没有科学证据表明六壬/梅花/紫微/奇门可以预测价格**。本文不主张、也不证明“玄学有效”。
- 六壬/梅花/紫微/奇门/八字均为**文档化的简化算法**（如简化四课/三传、简化星曜/四化、简化起卦/体用），**不是完整命理排盘**，不能当作命理服务或投资依据；名称只用于说明算法来源与对照。
- 对照设计：`full`（含 133 维）vs `full-no-cn`/`no-cn`（不含术数）只能说明“这套特征+容量在本组数据上有增量”，不能单独隔离术数因果；需要同容量、无术数、多 seed、多窗口的进一步消融。当前结论是“可能有一点增量、未证明、不是 65% 的解药”。
- 历法表范围 2022-12..2029-02；超出范围的行为见 `chinese.py` 文档（不要外推到更远）；节假日/节气以表为准；任何日历特征不读取未来价格或未来政策。

## 5. 手动部署与回退（1.0.58 实测）

- 元始页 **模型版本区**：宏观组现在 4 个——`ys-macro-20261218-081830`（full，active·当前部署）、`ys-macro-20261217-191405`（base baseline，archived）、`ys-macro-ft-20261218-064452`（base 微调，archived）、`ys-macro-ft-20261217-191516`（base 微调，archived）；统一组 3 个 `ys-unified-*`。full 行显示 `全量模型 v2 · 含中国术数`、`341 维 · 440,354 参数`、阈值 `|p−0.5| ≥ 0.2062`、指标 `overall 51.9% · hc20 54.1%@28.8% · tier10 56.5%@15.6% · net −18.6 bp`；base/ft 行阈值 `0.1928`、116 维/137,122。截图 `docs/demo/23-macro-full-rollback.png`（lead 随后落盘）。
- **每个 archived 宏观版本有「部署 / 回退到此版本」按钮**（active 行没有）；点击调用 `POST /d01/api/yuanxi/macro/deploy`，body `{active:true, version, days:7, startLive:true, threshold:<该版本阈值>}`；成功提示：`已部署/回退到 <version>：主引擎下一 tick 使用；7 天 loop 下一 live 边界用新版本（已运行时不重启）（阈值 …）`。CLI：`node scripts/yuanshi-macro-train.mjs deploy --version <version>`。**只有 `deploy` 路由，没有单独的 rollback 路由**——“回退”就是选旧版本 deploy。
- 阈值与元数据来自按版本 sidecar `models/<version>.json`（label/threshold/featureSet/paramCount/inputDim/metrics/featureGroups…）：deploy 自动切换阈值（full `0.20618413`；base/ft `0.1928419`），显式 `threshold` 优先；未知版本 → `unknown_version`，不写 deploy；保留 `thresholdTier` 等。
- 生效时机：部署只改 `deploy.json` → **主引擎下一 tick 使用**；**运行中的 loop 不重启**（同 pid/argv）；版本切换后当前 slot 的旧版本 live 行被忽略（`version_mismatch`，灰显、不新开、`flatten`），**新版本从下一个 UTC 4h/8h/12h/24h 边界 + grace 生效**。loop 已停时：`startLive:true` 会启动，`false` 只部署。
- **真实操作记录**：从 `ft-20261218-064452` deploy `ys-macro-ft-20261217-191516` → `previousVersion=ft-064452, changed:true, already_running:true, pid 12580 不变, threshold=0.1928419`；再 deploy `ys-macro-20261218-081830` → `previousVersion=ft-191516, changed:true, already_running:true, pid 12580 不变, threshold=0.20618413, active full`；模型列表 active 随之变化。**两次都没有因 deploy 重启 loop**。之后因 full 需要新 `live.py`（旧 loop 进程仍是 base 代码），lead 手动 stop+start loop——这不是 deploy 的行为。
- **full 需要新 `live.py` 代码**：旧 loop 进程是 base 版 live.py，不能仅靠 deploy 加载 full 新特征；要切 full 并让 live/warmup 用 full，需要停止旧 loop 再用新代码/新 run 启动。1.0.58 安装包含新 `live.py`/`chinese.py`/`model.py`/`data.py`/`train.py`；独立安装/仓库运行时需同步。full checkpoint 可被 live.py 自动识别（从 ckpt 读 featureSet/modelSize）；`live.py smoke --state-dir d01-quant-full` 实测 exit 0 / 17.2s / CUDA / 4 profile 出预测；base ckpt 回归 OK。
- 切回旧版本也可以用 deploy 回旧 base/ft；切回 `engine=yuanshi` 用 171257 是另一层（config，不是 macro deploy）。`engine=macro` 下主引擎只认 `deploy.version/modelPath`。

## 6. 当前运行状态（2026-12-18 08:26Z 左右）

- **部署**：`deploy.json` active=true、version `ys-macro-20261218-081830`、modelPath `models/ys-macro-20261218-081830.pt`、threshold **0.20618413**、profiles `4h/8h/12h/24h`、tier 20。
- **loop 重启**：旧 loop（pid 12580，base 代码）在 08:25:37Z 优雅停止（`stop.ok`/`stopped true`/`forced false`）；**新 run 08:25:39Z → ends 2026-12-25T08:25:39Z（本地 12-25 16:25），pid 42032**、`state=running`、`lastError=null`、nextTick `12:03:00Z`；新 `live.py` 识别 full ckpt；`evolution.json` 保留 accepted 2 / rejected 1（3 轮）；新 warmup 656 经验。
- **新 run warmup（历史回放，且 full 模型训练时见过其中部分段，非干净未来样本外！）**：656 forecasts/outcomes、176 trades、equity 100,000 → **100,886.86（+0.89%）**、overall **59.15%**、高置信 **66.39% @ 实际覆盖 36.74%（241 条）**、exp 656；`liveF=0/liveO=0`。**不能写成“65% 达标/未来准确率/稳定盈利”**——这是回放，含训练见过段；新 run 下一 live 4h/8h 边界 **12:00Z（本地 20:00，grace→约 12:03Z）**。
- **主纸面**：仍 running（`runId=8c2c4dfb-d119-4b9f-adf8-55439c1a8dd9`、goals 999/999/168h/99999、start ~07:06:30Z）；截至 08:26Z paper=100,000、0 仓/0 trades/0 opens。**08:00Z 第一次真实 live（base ft 模型）**：08:03:22Z 写 8 条（4h/8h 各 4 品种；prob .344–.418、confidence .082–.156），**全部低于阈值 0.1928419 → highConf 0、traded 0；主纸面未开仓（不是故障，未强开）**。full 新 run 的 08:00Z slot 无 live 行 → 主纸面当前 forecasts `no_forecast`（灰显）；**下一 20:00 本地/12:00Z 边界起 full 用阈值 .20618413 生成 live；是否高置信、主纸面是否开仓未知，以 state 为准**。
- **实盘**：仍**没有真实下单**：`trading.mode=paper`、`liveEnabled=false`、OKX/Binance 无密钥、`okx.simulated=true`、Binance testnet；同一 `engine=macro` 实盘路径已接。要实盘需用户在 设置→交易所 填 OKX API（交易权限、勿提现）/Binance、关模拟盘、启用实盘并切 `mode=live`；lead 之后验 venue/对账/最小单。**不可写“已实盘/已用真钱/已赚钱”。**
- 独立 loop 与主纸面仍是两本账（`live/ledger.json` vs `state/paper.json`）；主纸面/实盘真实成交/滑点/手续费未回灌 experience。

## 7. 限制与下一步

- **65% 未达到**；full overall 0.5193、hc10 最高 0.5649；hc20 最高仍是 base 0.5446；netMean 全负、低于 alwaysDown；warmup 含训练见过段，不能当未来成绩；7 天最终未知；不保证盈利/越用越强。
- full 不是全面优：24h 更弱（0.4710）、hc20/hc30 base 略高、train .881 过拟合更重、参数 3.2×、训练更久（89.5s vs 53.6s）；单次 3-seed、早停轮数少，噪声大。
- 术数特征无科学证据；简化算法不是完整命理排盘；no-cn 差异不能单独归因于术数；历法表到 2029-02；未做同容量/多 seed/多窗口消融，**不能宣称“玄学有效”**。
- 数据：DVOL BNB/SOL 未抓到（0+mask）；额外 Yahoo 10 资产只有约 2 年日线；OI/多空/taker 历史覆盖仍以 Binance 可得为准；衍生品/额外宏观日频按 D-1 ffill。
- full 需要新 `live.py` 才能跑 live/warmup；仅 deploy 不会让旧进程识别 full 新特征；运行中 deploy 不重启 loop；新版本在下一 UTC 边界+grace 生效；旧 slot 旧版本行被忽略（`version_mismatch`）。
- 实盘未启用（无密钥、paper、无真实订单）；主纸面 0 交易、08:00Z 首次 live 全非高置信；下一 12:00Z 是否产生信号/开仓未知；主纸面/实盘真实成交未回灌 experience。
- 进程不保活；7 天后需重新上线/启动；新 run 重置 live 账本并重新 warmup（evolution 保留）；`deploy.active=false` 暂停；`live/stop.flag` 优雅停止。
- 未签名、不内嵌 Python/torch；macOS 无 1.0.58 安装版；GPU 只在 RTX 4060 Ti + torch 2.6.0+cu124 验证；模型结果不构成投资建议。

## 8. 文件、测试与复现

- 代码：`Project-YUANSHI/tools/yuanshi_macro/{chinese.py,data.py,model.py,train.py,live.py}`；报告/结果 `data/yuanxi-macro/RESULTS.md`、`research/full_v2_{base,no_cn,full}_report.json`；`tools/yuanshi_macro/README.md`。
- 复现（Project-YUANSHI 根目录；CUDA/CPU 均可，CUDA 为实测环境）：

```bash
# base / no-cn / full 对照（建议同 state 或独立 state）
python tools/yuanshi_macro/train.py --feature-set base --model-size base --profiles 4h,8h,12h,24h --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --device cuda
python tools/yuanshi_macro/train.py --feature-set full-no-cn --model-size full --profiles 4h,8h,12h,24h --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --device cuda
python tools/yuanshi_macro/train.py --feature-set full --model-size full --profiles 4h,8h,12h,24h --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --device cuda
```

- 手动部署/回退：`node scripts/yuanshi-macro-train.mjs deploy --version ys-macro-20261218-081830`（或元始页模型版本区按钮）；当前 deploy/阈值以 `state/yuanxi/macro/deploy.json` 与 `models/<version>.json` 为准；loop 状态 `live/status.json`；主纸面 `state/paper.json`。
- 测试（lead 口径，以最终测试/CI 为准）：macro Python **30/30**（`test_chinese.py` 10 + 旧 20）；全量 Node **467/466 pass/1 fail**（旧 Windows symlink 环境）；YUANSHI UI **32/32**；macro-engine **10/10**；macro-platform **15/15**；scripts 6/6；quant-toolbar 2/2。CI 以 lead 最新推送为准。
- 1.0.58 资产/更新、界面改动（手动部署/回退、设置入口、低置信灰显、v3.8.4 清理）见 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)；当前 loop/主纸面状态见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) 与 `state/`；研究模型口径见 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)。
