# YUANSHI-Macro（元始宏观增强模型，研究阶段）

> 2026-12-17/18 · 研究/训练阶段文档。相关：[统一模型](YUANSHI-UNIFIED.md) · [运行环境与回退](RUNTIME-COMPATIBILITY.md) · [演示](YUANSHI-DEMO.md) · [1.0.55 Release 说明](RELEASE-NOTES-v1.0.55.md) · [1.0.57：主引擎 engine=macro 与模拟盘/微调](YUANSHI-MACRO-LIVE.md) · [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)。
> 训练器与完整字段见 Project-YUANSHI 的 [`tools/yuanshi_macro/README.md`](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/tools/yuanshi_macro/README.md)；数字表见 [`data/yuanxi-macro/RESULTS.md`](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/RESULTS.md)。

> **1.0.58 更新（2026-12-18 08:26Z）**：当前 `engine=macro` 部署 **full v2 `ys-macro-20261218-081830`**（341 维 / 440,354 参数，含 133 维中国术数/历法；阈值 `.20618413`）；1.0.57 的 `ft-064452`（base 116 维、`.1928419`）成为历史；full 有独立对照（base/no-cn/full；65% 未达、full 非全面优），详见 [YUANSHI-ALL.md](YUANSHI-ALL.md) 与 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)。下方数字/结论为 base 研究记录，仍然有效（65% 未达、netMean 全负、warmup 为回放）；当前 full 的 warmup/部署/loop 状态见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) §0。
**一句话：** 这是一个多源宏观数据 + 1D CNN 的研究模型。**1.0.57 起它通过主引擎 `engine=macro` 接入 D-01 的主纸面/实盘路径**（当前主 config 已切 `macro`，主纸面已 reset 并运行；实盘未启用、没有真实下单；独立 7 天模拟盘 + 门控微调仍在跑，详见 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)）。真实 test 方向准确率在 **0.492–0.524**，20% 高置信度档 **0.485–0.571**，10% 档最高 **0.586**；**65% 目标未达到**。它不改变统一模型 `ys-unified-20261217-171257` 的 registry/active 结论。

## 1. 它是什么，不是什么

- 一个独立训练器：`Project-YUANSHI/tools/yuanshi_macro/`，把 K 线技术特征、跨资产宏观、加密/链上代理、政策文档计数与时间/事件日历拼成 116 维输入，用 1D CNN + MLP 预测未来 1 根 bar 的方向与收益。
- 训练只写 `<状态根>/state/yuanxi/macro/`（默认 `~/.dsh/d01-quant/state/yuanxi/macro/`，`D01_STATE_DIR` 可改）；`data/yuanxi-macro/` 是数据快照与结果存档。**不写**模型服务注册表、线上 `unified/`、预测台账或纸面账本。
- 不是统一模型（`ys-unified-*`）的替代，也不是 `engine=rules`。1.0.57 起它是第五个主引擎值 `engine=macro`：`engine=macro` 时主 D-01 纸面/实盘使用 `deploy.json` 指向的宏观模型（当前 `ys-macro-ft-20261218-064452`），只吃 `source="live"` 的高置信 live 预测（warmup 不进主交易信号）；`engine=macro` 时统一效果卡隐藏、171257 不参与主决策。当前主 config 已是 `engine=macro`、`timeframe=4h`；实盘未启用（无密钥、paper）。历史 `engine=yuanshi`/171257 仍保留在 unified registry，切回时可用。
- 不是完整全球新闻/政治库。政策维度只有 Federal Register 关键词日计数 + 事件日历 + 跨资产价格代理；没有实时新闻、GDELT、Wikipedia 或真实大选结果面板。

## 2. 数据源与覆盖（2026-12-17/18 真实抓取）

| 来源 | 内容 | 覆盖/说明 |
| --- | --- | --- |
| Binance USD-M 永续 + 现货 + funding | 4 品种（BTC/ETH/SOL/BNB）K 线、现货 K 线、资金费率 | 1h 9,600 根、4h 3,800、8h 1,900、12h 1,300、24h 700（映射 `1d`），4 品种 |
| Yahoo Finance 日线（2 年） | 19 资产：WTI、Brent、黄金、美元指数、美债 10Y、VIX、标普 500、纳指 100、SMH、XLE、KRE、TLT、NVDA、COIN、MARA、FXI、上证、USD/CNY、铜 | 2024-12-17..2026-12-17（约 731 天） |
| alternative.me | Fear & Greed | 2018-02-01 起（3,238 行） |
| DefiLlama | 稳定币总供给 | 2017-11-29 起 |
| mempool.space | 算力（全历史日） | 2009-01-03 起（6,558 行） |
| Federal Register API | 6 个关键词（energy、tariff、china、digital assets、semiconductor、sanctions）的文档日计数 + 7 日均 | 2024-11-01 起，约 1.8 万 doc dates |
| 事件日历 | FOMC 2025/2026 决策日（公开日程，近似）、2026-11-03 中期选举 | 事先公开的日程，不是未来观测 |

抓取时不可用或未使用：FRED（超时）、Stooq（HTML 变更）、GDELT（429）、Wikipedia pageviews（429）、Polymarket 历史（只有当前快照，未用）。因此“宏观/政策”是有限的代理变量：跨资产价格、波动、政策关键词计数与日历，不是新闻语义或政治事件全貌。

## 3. 因果对齐与切分

- bar 收盘的 UTC 日记为 D：宏观日线只读**日期 ≤ D-1** 的最后一个值（周末/节假日沿用前值）；z60 只用该日之前 60 个交易日；政策文档只计 `publication_date ≤ D-1`；资金费用 `fundingTime ≤ bar close`；事件只用事先公开的日程。`tests/test_macro.py` 有因果测试。
- 每个 profile 按 `entry_ms` 时间顺序 **train 60% / val 20% / test 20%**，在 train→val、val→test 边界各丢弃 `H` 个样本（purge）；test 只在最后评一次（online 阶段除外）。
- 标准化 `(x-mean)/std` 只用 **train** 样本 bars 拟合，clip ±5、NaN→0；缺失不单独设 mask（宏观/政策覆盖较全；hashrate 用全历史）。
- 标签：`future_return = close[t+H]/close[t] − 1`，`up = future_return > 0`，`net = future_return − 0.0016`（16bps 往返成本）。`acc` 是未扣费方向准确率；`netMean = mean(sign(p−0.5)×future_return − 0.0016)`，是逐样本原始小数，不是 bp，也不是组合净值。

## 4. 特征与模型

输入固定 `D=116`，`seq_len=32`：**动态 102 + 静态 14**。

| 块 | 维数 | 内容 |
| --- | ---: | --- |
| 技术 | 24 | 来自 perp OHLCV+taker：r1/r3/r6/r12/r24/r48、vol12/24、range、body、close_pos、上下影线、turnover_log、vol_z、buy_ratio、taker_delta、RSI14、MACD 与 hist、trend_ma、ma_dist、hl24、close_pos24 |
| 加密 | 11 | funding_last/mean3、basis、basis_z24、spot_vol_ratio、F&G level/chg7、稳定币 chg1/chg7、算力 chg1/chg7 |
| 宏观 | 38 | 19 资产 × `ret1d` + `z60`（过去 60 交易日 z-score） |
| 政策 | 12 | 6 关键词 × `log1p(count)` + `log1p(ma7)` |
| 时间/事件 | 17 | sin/cos hour/dow/month、周末、月末/季末、亚/欧/美时段、距 FOMC 天数与窗口、距中期选举天数与窗口等 |
| 静态 | 14 | tf one-hot 8 + `log2_horizon_h` + `horizon_h_norm` + 品种 one-hot 4 |

- 网络 `MacroCNN`：3 层 Conv1d（102→64→64→96，GroupNorm + GELU + Dropout）→ mean/max pool → 拼静态 14 维 → MLP 256→128 → 两个头：`net` 回归、`up` logit。**137,122 个参数**；`architecture`、`paramCount` 见 `report.json`。
- 损失：`BCEWithLogits(up_logit, up) + 0.1 × SmoothL1(net×100, target×100)`（CE 为主；默认 `net_loss_weight=0.1`）。AdamW lr 1e-3→1e-5 cosine、wd 0.01、batch 256、grad clip 1.0；CUDA 用 AMP；`--seeds` 默认 3（quick 1），每个 seed 独立 best（按 val acc、平手看 netMean），最后对概率/净收益取均值。
- 训练：`--epochs` 未给时跑到 `--max-hours`（默认 4 小时硬上限）或早停；早停看 val acc（平手 val netMean），`--patience` 默认 12（quick 5）、`--min-epochs` 默认 15（quick 12）；`--no-early-stop` 关闭。`--resume` 按 seed 续训；`--online` 为历史回放；`--online-only` 只跑在线阶段。
- 设备：CUDA 优先，CPU 可回退；本次真实运行的 `device=cuda`、RTX 4060 Ti 16GB、`torch 2.6.0+cu124`（CUDA 12.4）；`peak_gpu_memory_mb≈64MB`（训练/评估全 CUDA，AMP）。训练速度约 **1–2 秒/epoch**（全量 41k 训练样本），因此 3 seeds×80 epochs 实测约 148 秒，不是跑满 4 小时。

## 5. 指标、阈值与 65% 目标

- `overall`：`acc`、`netMean`、`hitRateAfterCost`、`highConfAcc`、`highConfCoverage`、`highConfSamples`；`profiles[key]` 同样字段并带 val 版本。
- **高置信度**：在 **val** 上按 `|p−0.5|` 的分位数选阈值，固定顶部覆盖率目标 **10% / 20% / 30%**；同一阈值原样用到 test。**test 的实际覆盖会与目标不同**（分布漂移），`confidence.tiers` 同时给出 `targetCoverage`、`threshold`、`valCoverage/valAccuracy/valSamples`、`testCoverage/testAccuracy/testSamples/testNetMean/testHitRate`。读高置信度准确率时必须同时读覆盖率和样本数，不能只拿小样本的高值当整体成功率。
- **65% 目标**：`targets.targetAccuracy=0.65`，`overallAccReached`、`highConfAccReached` 分开报告；达不到就写未达，不改指标名、不用“高置信度”冒充整体。本次所有 run 两个目标都未达到。
- `baseline`：alwaysUp / alwaysDown 的方向准确率与 netMean（LB 长周期：alwaysUp 0.4997、alwaysDown 0.5003，alwaysDown netMean −0.000941）。

## 6. 真实结果（2026-12-17/18，CUDA）

全部为真实数据上的真实运行；没有修改数字。更完整的表、逐 profile 与存档见 [RESULTS.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/RESULTS.md)。

| run | 数据/训练 | 耗时 | test acc | test netMean | 20% 高置信档（实际覆盖，n） | 10% 档 | 30% 档 |
| --- | --- | ---: | ---: | ---: | --- | --- | --- |
| Q `--quick --online` | 5 profile，6,000 训练样本，12 ep | 9.75s | 0.4922 | −0.001862 | 0.4854 @13.7% (1,885) | 0.4743 @7.4% | 0.4970 @20.7% |
| F 全量 24 ep 单 seed | 41,130 训练样本，早停 18 ep | 24.4s | 0.5127 | −0.001961 | 0.5282 @22.1% (3,033) | 0.5442 @13.5% | 0.5225 @31.9% |
| F2 全量+正则 | dropout 0.3 / wd 0.05 / lr 5e-4，26 ep | 34.8s | 0.5100 | −0.001659 | 0.5254 @25.6% (3,517) | 0.5282 @… | — |
| **L24 仅长周期（诊断最好）** | 4h/8h/12h/24h，单 seed，24 ep 早停 19 ep | 13.3s | **0.5244** | −0.001642 | **0.5708 @22.4% (1,356)** | **0.5864 @11.4% (620)** | 0.5488 @31.8% |
| LA 长训（无早停） | 长周期，3 seeds × 80 ep（240 ep） | 148.1s | 0.5190 | −0.001961 | 0.5308 @20.4% | 0.5614 @9.7% | — |
| **LB 长训（当前默认 report）** | 长周期，3 seeds，早停 19/27/16 ep（共 62 ep） | **37.7s** | **0.5172** | **−0.002347** | **0.5478 @21.4% (1,298)** | 0.5581 @10.2% (620) | 0.5335 @30.8% (1,865) |

- **65% 未达到**：所有 run 的 overall acc 在 **0.492–0.524**，20% 高置信度档在 **0.485–0.571**，10% 档最高 **0.586**（L24 单 seed 诊断，n=620、覆盖 11.4%），30% 档 0.50–0.55。没有任何一项接近 0.65。
- **净收益为负**：`netMean` 全部在 **−0.0016 到 −0.0023**，低于或接近 alwaysDown 基线（−0.00094）；`hitRateAfterCost` 约 0.36–0.44。没有扣费后正收益的证据。
- **过拟合/信号弱**：train acc 约 0.62–0.74（LA 到约 0.91），val 0.51–0.53，test 0.49–0.52；训练更久没有提高 test，LA 与 LB 接近（0.5190 vs 0.5172）。
- **1h 噪声大**：全 5 profile 中 1h 占约 56% 样本，test acc 约 0.50–0.52；去掉 1h 后长周期诊断的 overall 与高置信度更高（L24 0.5244 / hc20 0.5708）。**24h 的 test 仅 535 样本**，波动大；4h/8h/12h 约 0.50–0.53。
- **LB（当前元始训练室显示 `ys-macro-20261217-191405`，与 1.0.55 的 `185017` 同配置/同指标；旧 LB 存档保留）逐 profile test**：4h 0.5181（hc 0.5858 @13.5%）、8h 0.5311（hc 0.5448 @29.1%）、12h 0.5034（hc 0.5362 @27.2%）、24h 0.4991（hc 0.4860 @33.5%）；train 0.7397 / val 0.5251；`elapsed≈38s`。**L24 是独立状态 `d01-quant-diag` 的诊断 run，不是当前 report**；当前 report 是 LB 配置（`191405`；`185017` 为 1.0.55 发布时的同指标版本）。
- 高置信度档的实际覆盖普遍偏离目标（20% 档实际约 13.7%–25.6%，per-profile 从 0% 到 55%），说明置信度校准在 train/val/test 间不稳定；必须连同覆盖率和样本一起引用。

### 6.1 在线阶段（历史 walk-forward 回放，不是实盘）

`--online` 把按时间排序的 test 流按 chunk（默认 256）依次揭示：先用当前模型对当前 chunk 预测（更新前、样本外）；候选 = 当前权重在最近 4 个 chunk + 当前 chunk 上微调；候选在**独立滚动 holdout（下一个 chunk）** 上 acc 更高（平手看 netMean）才接受，否则保留旧权重。`online.json` 同时给 `beforeAcc`（初始模型在整个流上）、`afterAcc`（最终模型在整个流上，**含适应步 in-sample**）、`walkForwardAcc`（各 chunk 更新前预测的加权均值，最诚实）。

| run | 步数 | accepted / rejected | beforeAcc → afterAcc（含 in-sample） | walkForwardAcc（更新前，样本外） | netMean before → after |
| --- | ---: | --- | --- | ---: | --- |
| Q（全 5 profile） | 54×256 | 14 / 40 | 0.4922 → 0.5000 | 0.5264 | −0.001862 → −0.001613 |
| LB（长周期，当前默认） | 24×256 | 14 / 10 | 0.5172 → 0.5446 | **0.5328** | −0.002347 → −0.000174（in-sample） |
| LA（长周期，无早停） | 24×256 | 10 / 14 | 0.5190 → 0.5472 | 0.5297 | — |

- 这是**历史回放验证**：用过去的 test 流模拟“遇到新数据→候选→独立 holdout 门控→接受/拒绝”；不是实盘/纸面反馈闭环，没有跨进程经验池，也没有把真实成交结果写入训练。
- `afterAcc` 含适应步的 in-sample 拟合，不能当作样本外成绩；`walkForwardAcc` 更接近“每步更新前”的表现，约 0.526–0.536，仍低于 65%，也不保证“越用越强”——被拒绝的候选、分布变化都可能让后续变差。
- `--online` 只用于研究回放，不进入主引擎；`engine=macro` 用的是 deploy 指向的模型（基线/门控微调后的 `ft-*`），不是 online 阶段权重。

## 7. 元始训练室（1.0.55 UI）与命令

元始页的 `◆ 元始训练室 · 宏观增强模型` 标有「研究预览」「CNN + 多源宏观」。**1.0.57 起可上线/下线、启动/停止 7 天模拟盘与手动微调；`engine=macro` 时主 D-01 纸面/实盘使用 deploy 指向的宏观模型**（当前主纸面已切 macro 并运行；实盘未启用）；不改变统一模型 171257 的 registry/active 结论；页面明确“65% 是目标，不是保证”。

- 截图：`docs/demo/16-macro-training-room.png`（元始训练室，最终 1.0.55 显示 `38s / 4h`）、`docs/demo/17-macro-training-report.png`（训练报告）、`docs/demo/18-quant-no-version-badge.png`（量化页去掉版本徽标）。第一次 1.0.55 构建曾有“耗时 37680s / 4h”的秒/毫秒混用显示 bug，之后修复并同版本重建（见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)）。
- 页面内容：阶段（待开始/准备数据/训练中/验证中/在线适应/已完成/已停止/失败）、epoch 与 seed、耗时/ETA、train loss、val acc、val 高置信度 acc+覆盖、val_net、实时曲线（loss/acc/high-conf）、日志尾、数据覆盖、逐 profile 表、overall/confidence/notes/limitations、online 结果（历史回放与门控，明确非实盘）。
- 按钮：**开始 4 小时长训**、**快速验证**、**停止训练**；无记录时为空态，可直接开始；运行时每 3 秒轮询，空闲 10 秒。页面显示的数据来自 `<状态根>/state/yuanxi/macro/` 的 `report.json`/`progress.json`/`online.json` 与日志，不是浏览器本地编造。
- HTTP 控制面：`GET /d01/api/yuanxi/macro/status`（`log` 可取尾部行数，默认 120，范围 1–2000）；`POST /d01/api/yuanxi/macro/start`（`maxHours` 1–24 默认 4、`epochs` 1–10000 可选、`quick:true`、`online:true`）；`POST /d01/api/yuanxi/macro/stop`。启动防并发（`start.lock`），停止用 `run/stop.flag`，必要时结束进程。
- CLI：`node scripts/yuanshi-macro-train.mjs start|status|stop`，支持 `--max-hours`、`--online`、`--quick`、`--epochs`、`--fresh`、`--state-dir`、`--json`、`--device`、`--profiles`、`--symbols`、`--seq-len`。训练器本体是 `Project-YUANSHI/tools/yuanshi_macro/train.py`。
- 1.0.55 的“开始 4 小时长训”实际参数：`--device cuda --profiles 4h,8h,12h,24h --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --online`。**4 小时是上限/可持续能力，不是本次跑满**：LB 早停在 62 个 epoch（37.7s），LA 固定 80×3=240 epoch（148.1s）；更久没有把 test 推高（LA train≈0.91、val≈0.53，过拟合）。
- 状态目录：`<状态根>/state/yuanxi/macro/{run/{run.json,progress.json,log.jsonl,stop.flag},report.json,online.json,models/{model.pt,best.pt,last.pt},cache/}`。训练快照在 `Project-YUANSHI/data/yuanxi-macro/`（约 1.15MB：`macro_daily.json`、`aux_daily.json`、`policy_daily.json`、`manifest.json`、`feature_names.json`、`report_latest.json`、`research/*`）。
- 复现（Project-YUANSHI 根目录；需要 Python 3.12 + numpy + torch；有 NVIDIA 可用 CUDA 版 torch）：

```bash
python tools/yuanshi_macro/train.py --quick --online --device cuda          # 快速验证
python tools/yuanshi_macro/train.py --profiles 4h,8h,12h,24h --epochs 24 --patience 12 --seeds 1 --device cuda
python tools/yuanshi_macro/train.py --device cuda --max-hours 4 --profiles 4h,8h,12h,24h \
    --epochs 80 --patience 10 --min-epochs 15 --seeds 3 --online
```

- 测试：`tools/yuanshi_macro/tests/test_macro.py` 10 条离线单测通过（含因果对齐）；D-01 平台侧 `tests/yuanxi-macro-platform.test.mjs` 与 UI 测试另计；1.0.55 全量 Node 回归 436 项 / 435 pass / 1 为本机符号链接环境失败（以 lead 最终复核为准）。
- 没有 GPU 的机器：训练器支持 CPU 回退（更慢）；`--max-hours` 是墙钟上限，CPU 上同样的 epoch 会占更多时间。元始训练室通过平台脚本启动训练器，使用可用的 Python/torch；它不属于 `engine=yuanshi` 的推理设备选择（后者见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)）。

## 8. 与主 D-01 纸面/实盘、171257 和发版的关系（1.0.57）

- **1.0.57 起主引擎 `engine=macro` 使用宏观模型**：主 config 为 `enabled=true, engine=macro, timeframe=4h, horizonBars=1, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten`，`universe=[BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT]`，`trading.mode=paper`；主 paper 已 reset 为 100,000、无仓无交易，session running（约 07:06Z→12-25 07:06Z，goals 999/999/168h/99999）。主引擎只吃 `source='live'` 的高置信宏观 live 预测（`highConf && confidence>=0.1928419` 且 `deploy.active`）；warmup 永不进主交易信号；无 live/非高置信 → covered 4、无 signal、`stalePolicy=flatten`，当前不回退 rules。下一 4h/8h 边界 2026-12-18T08:00Z（本地 16:00，grace→约 08:03Z），主纸面下一 tick 起使用；实际以 state 为准。
- **实盘尚未启用**：同一 `engine=macro` 路径已接（`trading.mode=live` 时走同一 adapter/风控/执行），但当前 `trading.mode=paper`、无 OKX API key/secret/passphrase、`okx.simulated=true`、`liveEnabled=false`、Binance 无 key/testnet=true；**没有真实下单/真实盈亏**。要实盘需用户填交易所 API（交易权限、不要提现）、关闭模拟盘、启用实盘并切 live；建议先主纸面/小仓/保留 risk；不保证盈利。不能写“实盘已启用/已用真钱/已赚钱”。
- **统一模型 171257 仍是 unified active**（171127/171221 archived；active map `4h|1/8h|1/12h|1` 未变）；但当前主 config 已是 `macro`，主引擎使用 deploy 指向的宏观模型（当前 `ys-macro-ft-20261218-064452`）；切回 `engine=yuanshi` 时 171257 仍可用。`engine=macro` 时统一效果卡隐藏；模型版本区同时显示统一 3 个 + 宏观组（当前部署 active、baseline/历史 archived；无统一 promote 按钮，由 deploy/微调门控管理）。
- **两本账**：主 D-01 纸面 `state/paper.json` 与独立宏观模拟盘 `state/yuanxi/macro/live/ledger.json` 分开；独立 loop（pid 12580）负责 live 预测、结算、经验、门控微调；主引擎读 deploy+live forecasts，不读独立 ledger 下单。微调晋升 → deploy 更新 → 主引擎下一 tick 用新版本。**主纸面/实盘真实成交、滑点、手续费未回灌 experience**（当前经验为独立 loop 同信号固定 1-bar 结果）；真实反馈闭环未完成，是下一步。
- **65% 未达/无收益保证**：baseline `ys-macro-20261217-191405` overall 51.72%、hc20 54.78%@21.4%、hc10 55.81%@10.2%、4h hc 58.6%@13.5%；全 run overall 0.492–0.524、hc20 0.485–0.571、hc10 最高 0.586；netMean 全负、低于 alwaysDown；warmup/独立模拟当前为负收益；7 天最终未知。研究结论不写成“已达成/稳定盈利/越用越强”。
- 1.0.55/1.0.56/1.0.57 的发版与更新分别见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)、[RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)、[RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md)；1.0.56 的 7 天独立模拟盘/事故见 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)；运行环境与回退见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。
## 9. 限制与下一步

- **65% 未达到**：整体 0.492–0.524、20% 高置信档 0.485–0.571、10% 档最高 0.586；`netMean` 全负、低于 alwaysDown 基线；train/val 差距大，信号弱且过拟合。不要写成“达到目标”“稳定 58%”或“接近 65%”。
- 高置信度依赖 val 阈值，test 实际覆盖会偏离目标；小样本档（尤其 24h test 535、10% 档 n=620）波动大，必须与 coverage、samples 同引。
- 数据限制：没有完整实时全球新闻/政治库；政策只有 Federal Register 6 关键词日计数 + 7 日均 + 事件日历 + 跨资产代理；无 GDELT/Wikipedia/Polymarket 历史；FRED/Stooq 不可用；FOMC 日期为公开日程近似；没有真实大选结果/两党轮替面板；Yahoo 日线只有 2 年，政策从 2024-11 起，1h 覆盖约 400 天；24h 样本少。
- 不是实盘/纸面反馈：`--online` 是历史 walk-forward 回放；`afterAcc` 含 in-sample；真实经验池、实时在线更新与“越用越强”都未验证。`--online-only` 仅用于重复评估，不进入主引擎。
- 4 小时是 `--max-hours` 上限；本次实际在 38s（LB）/148s（LA）完成，没为了时长空跑。更久训练（240 epoch）未改善 test。
- 已接 `engine=macro` 主引擎（1.0.57），但**尚未实盘**（无交易所密钥、paper）；主纸面/实盘真实成交未回灌经验；实盘前仍需 venue/对账/最小下单/风控验证与用户显式开启。不能写“已实盘/已赚钱/可稳定盈利”。
- 后续方向（未做）：真实经验池/纸面回流、更多信号（新闻/期权/持仓/链上细项）、per-profile 权重或单 profile 建模、更强序列模型、walk-forward 重训、校准与成本模型；这些不保证能把准确率推到 65%。
- 结果不构成投资建议；不保证盈利。GPU/设备限制见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)；发版与已知限制见 [RELEASE-NOTES-v1.0.55.md](RELEASE-NOTES-v1.0.55.md)。
