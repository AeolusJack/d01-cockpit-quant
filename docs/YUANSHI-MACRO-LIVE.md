# YUANSHI-Macro 上线与 7 天模拟盘（研究/模拟账户）

> 2026-12-18 · 桌面 1.0.56 起。相关：[YUANSHI-MACRO.md](YUANSHI-MACRO.md)（研究模型与 65% 目标）· [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md) · [运行环境与回退](RUNTIME-COMPATIBILITY.md)。
> 流程/字段/简化/实测的原始说明见 Project-YUANSHI 的 [`data/yuanxi-macro/LIVE.md`](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/LIVE.md)；快照见 `data/yuanxi-macro/live_snapshot/`。
> **2026-12-18 修复记录**：首轮 loop（19:14:52Z–06:44:15Z）因 live 边界 `entry_ms` 与 Binance `close_time` 差 1ms，live 预测一直为 0；同时 `--finetune-once` 会覆盖 `live/run.json`、旧的 refresh 警告不会被清除。已修复并在 06:44:22Z 重启新一轮 7 天 run（ends 2026-12-25T06:44:22Z），详见 [INCIDENT-2026-12-18-MACRO-LIVE.md](INCIDENT-2026-12-18-MACRO-LIVE.md)。以下“7 天 run”表格主要是首轮快照；新 run 的 warmup/当前值以 `state/yuanxi/macro/live/status.json` 与事故记录为准。

**一句话：** 1.0.56 让宏观研究模型可以“上线”到它**自己的独立模拟账户**，并跑 7 天 UTC 边界模拟盘；达到经验门槛后可手动或自动做门控微调。它**不是**主 D-01 纸面账本、**不是**真实下单，也**不改变线上 171257**；warmup 是历史回放，当前权益为负（−6.59%），7 天最终结果还未知。

## 0. 模型版本列表与生效范围（2026-12-18）

元始页「模型版本」只渲染**统一模型注册表** `state/yuanxi/service/unified/registry.json` 里的 `ys-unified-*`；当前是 `171127 / 171221 / 171257` 三个（`171257` 生效，前两个 archived）。**训练室的 `ys-macro-* / ys-macro-ft-*` 属于另一套宏观研究模型，不写入这个注册表**，所以不会出现在该列表里；它们保存在 `state/yuanxi/macro/models/`（`model.pt`、`ft-*.pt`），版本/报告在 `report.json`、`deploy.json`、`evolution.json`。当前部署的是 `ys-macro-ft-20261218-064452`（`deploy.json active=true`）。

| 模型 | 存放/注册 | 当前生效范围 |
| --- | --- | --- |
| 统一 `ys-unified-20261217-171257` | unified registry；active map `4h|1 / 8h|1 / 12h|1` | 主 D-01 纸面在 `engine=yuanshi` 时使用（当前 config：`engine=yuanshi`、`timeframe=12h`、`mode=primary`、`trading=paper`）；**主纸面 session 目前 stopped（manual，2026-12-17T17:14:32Z 起没在跑），所以现在没有主纸面交易**；若重新启动主纸面，12h 生效的是 171257 |
| 宏观 `ys-macro-ft-20261218-064452` | `state/yuanxi/macro/`，**不在** unified registry | **只在独立「元始宏观模拟盘」7 天 loop** 生效（deploy active，loop pid 12580 running）；不接主 D-01 paper、不接主引擎/服务 forecast、不改 171257；warmup 是历史回放；下一 live 预测本地 16:00（UTC 08:00）边界起 |
| 实盘 | — | 当前 `trading.mode=paper`，**没有真实下单**；主实盘未启用/未验证，macro 也没有接主实盘。实盘即使以后打开主引擎，默认只会用已注册的 unified active（171257），不会自动用 macro；先把 macro 接主纸面并充分验证，再谈实盘 |

要把 macro 变成主量化盘可用的模型，需要额外做（本轮**未做**）：D-01 `engine=macro` 信号桥 / 服务 forecast 适配、macro 版本注册与上线切换、主纸面 runner 的成交/结算/门禁回归；以及把 macro 版本显示在「模型版本」区（目前该区只有 unified）。在完成前，**不要把“上线”理解为主 D-01 纸面或实盘已经切换到宏观模型**。

## 1. 范围：什么被“上线”，什么没有

- “上线”指把 **YUANSHI-Macro** 的 `MacroCNN`（训练产出的 `ys-macro-*` / 微调后的 `ys-macro-ft-*`）部署到 `<状态根>/state/yuanxi/macro/deploy.json`，供**独立宏观模拟盘**使用；模拟盘有自己的 `live/` 账本、预测、结果与经验文件。
- 主 D-01 的纸面账本 `state/paper.json`、主引擎与线上统一模型 `ys-unified-20261217-171257` **不变**：宏观模拟盘不与主账本混用、不影响主 Runner/决策/持仓；没有接主 D-01 的 `/v1/forecasts` 或 `/v1/unified/forecast`。元始页也写明“线上仍是统一模型 171257；上线后由元始宏观模拟盘使用部署的 MacroCNN（独立研究账户，不改主 D-01 纸面账本）”。
- 不真实下单、不接触交易所密钥、不使用杠杆/资金费/滑点；7 天结果只是研究模拟，不保证收益；`accepted` 的微调也不等于实盘更强。
- 要真正接入主账本/服务 forecast，仍需另做推理接口、验证门、风险与回退；本轮没有做。

## 2. 本次部署与 7 天 run（已发生）

| 项 | 值 |
| --- | --- |
| 部署 | `deploy.json`：`active=true`、profiles `4h,8h,12h,24h`、threshold **0.1928419**（验证集 20% 高置信档 `|p−0.5|`）、`initialCapital=100000`、source `manual` |
| 模型 | 基线 `ys-macro-20261217-191405`（4h/8h/12h/24h、3 seeds、早停 62 epoch、35s；与 1.0.55 的 LB 同配置/同指标：overall 51.7162%、hc20 54.7766%@21.4%、hc10 55.8065%@10.2%、4h hc 58.6%@13.5%）；当前默认 report 是它，旧 LB 存档 `research/long_run_report.json` 仍保留 |
| 运行窗口 | startedAt `2026-12-17T19:14:52Z` → endsAt `2026-12-24T19:14:52Z`（7 天）；界面按本地 CST 显示 12-18 03:14 → 12-25 03:14 |
| 循环 | `live.py run` detached，loop 每 30 秒 tick；`--warmup-days 14 --evolve-every 24 --min-experience 24 --device cuda`；状态 `running`，`lastError=null`；约 19:15:30Z 快照 `ticks=2`，截图时 `ticks=6` |
| 下一个 tick | 下一个 4h 边界 20:00Z + grace 180s → `nextTickAt=2026-12-17T20:03:00Z`；到边界才会产生 live forecast |
| 快照统计 | `forecasts=656`、`outcomes=656`、`trades=149`、`openPositions=0`、`experienceSamples=656`，**全部来自 warmup；live 交易 0 笔**（19:16Z 前后） |
| 当前模型版本 | `ys-macro-ft-20261217-191516`（第一轮门控微调 ACCEPTED 后切换；见第 4 节） |

启动命令（与平台脚本/UI 按钮同参数）：

```bash
python tools/yuanshi_macro/live.py run --state-dir <状态根> --days 7 --interval 30 \
    --warmup-days 14 --evolve-every 24 --min-experience 24 --device cuda
```

## 3. Warmup：历史回放，不是未来样本外

启动时先从最近 14 天 ∩ 原 report 的 **test-safe 段**（模型训练时未见过）回放，窗口 **2026-12-03T19:59:59Z..2026-12-17T15:59:59Z**（exit bar 已收盘）：

| 指标 | 值 | 说明 |
| --- | ---: | --- |
| forecasts / outcomes | 656 / 656 | 全部写入 `live/forecasts.jsonl`、`live/outcomes.jsonl` |
| 模拟交易 | 149 笔（全部已平仓） | `trades=149`、`closedTrades=149`、`openPositions=0` |
| 权益 | 100,000 → **93,410.26** | **−6.59%**；按 16bps、10% notional、最多 8 并发仓的简化规则；不逐 bar 盯市 |
| overall acc（warmup） | **52.13%** | 方向准确率；不是 65% |
| 高置信度 | **51.96% @ 实际覆盖率 31.10%（204 高置信样本）** | 阈值取 val 20% 档，但 warmup 实际覆盖 31.1%——分布漂移；必须与覆盖率/样本同读 |
| 经验样本 | 656 | `experience/experience.jsonl`，供微调与统计 |

**warmup 是历史回放，非未来样本外、非实盘**；149 笔/收益不是 7 天成绩，也不是“上线后已赚/已亏”的证明。当前 warmup 是负收益；不要把 52.1% 或 51.96% 写成“达到 65%”或“稳定盈利”。

## 4. 微调与自进化（门控）

- 手动：元始训练室「微调模型（经验回放 + 门控）」按钮 → `POST /d01/api/yuanxi/macro/finetune`（`{}`），或 `node scripts/yuanshi-macro-train.mjs finetune`、`python tools/yuanshi_macro/live.py --finetune-once --state-dir <root>`。随时可用。
- 自动：`outcomes总数 ≥ min-experience(24)`、自上次后**新增 outcomes ≥ evolve-every(24)**、距上次进化 ≥10 分钟、且 `deploy.active=true` 时尝试；首次无历史时 warmup 后即可触发一轮。每 24 个新 outcomes 才尝试一次，不是每个 tick。
- 一轮的做法：取全部已结算经验，按 `(profile,symbol,entryMs)` 对回 bars；**holdout = 按 `entryMs` 排序的最后 ≤128 条经验**（不参与训练）；训练 = 其余经验 + 最近 512 条 test-safe replay；候选 = 对当前全部 seed 微调（AdamW lr 2e-4、1 epoch、batch 256、CE + 0.1×SmoothL1）；在 holdout 上比较。
- 门控：候选 holdout **acc 严格更高**（平手看 `netMean`）才晋升；否则保留旧模型（`rejected` 或 `skipped`，不写 ft、不改 deploy）。晋升时保存 `models/ft-<UTC>.pt`（含全部 seed 的 `states`、`parent`、`fineTune` 元数据；mean/std 沿用父模型），`deploy.version` 改为 `ys-macro-ft-*`、`modelPath` 指向该文件，并保留 active/threshold/profiles/initialCapital；`live/status` 的 `modelVersion` 随部署切换；`evolution.json` 记录每轮 `{at, versionBefore, versionAfter, samples, trainSamples, replaySamples, holdoutSamples, beforeAcc, candidateAcc, beforeNetMean, candidateNetMean, accepted, reason}`。
- **本次第一轮（19:15:14Z）ACCEPTED**：`samples=656`、`trainSamples=2048`（含 1,520 replay）、`holdoutSamples=128`；`beforeAcc 0.546875 → candidateAcc 0.695312`；`beforeNetMean −0.00049947 → +0.00479383`；`ys-macro-20261217-191405 → ys-macro-ft-20261217-191516`（`models/ft-20261217-191516.pt`）；`evolution.json`：rounds=1、accepted=1、rejected=0、skipped=0；`live/log.jsonl` 有 `candidate_promoted`。
- **门控不是收益保证**：holdout 只有 **128 条**，`beforeAcc/candidateAcc` 来自历史 replay；`accepted` 不代表未来/实盘更强，之后仍可能 `rejected`。另有诊断（复制 state、经验 1,996 的 `--finetune-once` 两次）被门控拒绝：`beforeAcc 0.7656 → 0.4375 / 0.7109`，保留了旧模型——说明门控能挡住退化候选，也说明指标会波动。
- 65% 目标仍未达到（整体/高置信度都未达）；微调没有把它变成 65%，也不保证“越用越强”。

## 5. Live 部分与 7 天生命周期

- 每 30 秒 tick：找当前 UTC 边界 `E=floor(now/tf)*tf`；`E ≥ startedAt` 且 `now ≥ E+grace(180s)` 且未处理时：刷新 Binance perp/spot/funding（失败用缓存并记 `lastError`，不整进程退出）→ 重建特征/标准化 → 先结算 pending 中到期且 exit bar 已出现的预测（写 outcomes、平仓、更新 ledger/equity）→ 生成新预测（写 forecasts，`highConf=|p−0.5|≥threshold`）→ 满足经验条件时尝试微调。
- 模拟成交（简化）：`entry=bar t 收盘`、`exit=bar t+1 收盘`、16bps 往返成本；**无滑点、无资金费、无杠杆**；每笔 notional=入场权益×10%、最多 8 并发仓；权益只在平仓时变化（不逐 bar 盯市）；149 笔是 warmup 回放按这套规则的结果。`pnl = notional × net`。
- 生命周期：`endsAt` 到点 → `state='done'` 退出；`live/stop.flag` → 优雅停止（`stopped`，删除 flag）；`deploy.active=false`（下线）→ `paused`，不新开仓、pending 仍结算、不退出；重新 `live/start` 恢复。`--days 7` 是创建/启动时的窗口。
- **新 run 会重置本轮 live 账本/forecasts/outcomes/experience 并重新 warmup（evolution 历史保留）**；中断的 pending 不续跑；机器休眠/重启/进程被杀**不会自动保活**，需要平台/用户重新启动 loop；7 天后需重新上线/启动。自动微调只按 24 新 outcomes 的条件尝试，不保证 7 天结束时一定有多少轮。
- 未来一周的实际结果以 `live/ledger.json`、`outcomes.jsonl`、`evolution.json`、`live/status.json` 为准；本文与截图是 19:16Z 前后的快照，**现在不能声称最终收益或胜率**。下一个 live 预测在 20:00Z(+grace) 之后才会出现；截图时 live 交易仍为 0。

## 6. 元始训练室 UI 与控制面（1.0.56）

元始训练室新增 `上线与 7 天模拟盘` 区（未上线时提示“线上仍是统一模型 171257…独立研究账户”）：

- 按钮：`上线模型并启动 7 天模拟盘`（`POST /d01/api/yuanxi/macro/deploy`，`{active:true, days:7, startLive:true}`）、`下线并停止模拟盘`（deploy `{active:false}`）、`停止模拟盘`（`POST /d01/api/yuanxi/macro/live/stop`）、`启动 7 天模拟盘`（`POST /d01/api/yuanxi/macro/live/start`，`{days:7}`）、`微调模型（经验回放 + 门控）`（`POST /d01/api/yuanxi/macro/finetune`，`{}`）。
- 展示：已上线/下线、版本、阈值/档位、profiles、上线时间、来源（手动/自动）；模拟盘状态（未上线/未运行/启动中/预热中/运行中/已暂停/已停止/已完成/出错）、运行窗口、剩余时间、ticks、预测/结果/模拟交易/已平仓/持仓、权益/收益率/准确率/高置信度/经验样本、自进化 accepted/rejected/rounds、最近一轮 `before→candidate`；运行中/已上线每 3 秒、否则 10 秒轮询 `GET /d01/api/yuanxi/macro/status`。
- 截图：`docs/demo/19-macro-live-7days.png`（已上线 `ft-20261217-191516`、阈值 0.1928419、运行窗口 12-18 03:14→12-25 03:14 CST、剩余约 6 天 23 小时、权益 93,410.26 / −6.59%、acc 52.1%、hc 52.0%@31.1%/204、经验 656、accepted 1 / rejected 0、round 191405→ft 54.7%→69.5%、holdout 128；按钮：下线/停止/微调）。截图为 1.0.56 最终版重装前后的真实 7 天 run 画面；实时数值以当前 state 为准。
- 脚本：`node scripts/yuanshi-macro-train.mjs deploy [--days 7] [--threshold 0..0.5] [--no-start]`（写 deploy.json 并启动 7 天 loop，除非 `--no-start`）、`live-start`、`live-stop`、`finetune`、`status`；训练器 CLI 见 [LIVE.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/data/yuanxi-macro/LIVE.md) 与 `live.py --help`。
- 状态文件（`<状态根>/state/yuanxi/macro/`）：`deploy.json`；`live/{status.json,run.json,stop.flag,log.jsonl,state.json,ledger.json,forecasts.jsonl,outcomes.jsonl}`；`experience/experience.jsonl`；`evolution.json`；`models/model.pt`（基线保留）、`models/ft-*.pt`（晋升候选）；训练/报告文件同 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)。训练器本体 `tools/yuanshi_macro/live.py`；快照 `data/yuanxi-macro/live_snapshot/{deploy,status,evolution,run,log_tail}.json`。

## 7. 与主 D-01 纸面/线上 171257 的边界

| 项 | 主 D-01 / 线上统一模型 | 宏观独立模拟盘 |
| --- | --- | --- |
| 引擎/模型 | `engine=yuanshi`、`ys-unified-20261217-171257` | `ys-macro-20261217-191405` / `ys-macro-ft-20261217-191516`（ys-macro 家族） |
| 账本 | `state/paper.json` 主纸面账本 | `state/yuanxi/macro/live/ledger.json`（独立） |
| 数据/预测 | `/v1/unified/forecast`、`mtf-state.json`、主 runner | `live/forecasts.jsonl`、`outcomes.jsonl`、`experience/` |
| 引擎状态/回退 | `autoFallback`/`fallbackEngine`、`rules` 等 | 不参与；模拟盘有自己的 `deploy.active`/`live/stop.flag`/7 天窗口 |
| 执行 | D-01 风控/账本（纸面或显式实盘流程） | 简化模拟成交（bar 收盘、16bps、无滑点/资金费/杠杆），**不真实下单** |
| 7 天结束/停机 | 不受影响 | `done`；需重新上线/启动；不自动保活 |

- 元始页“上线”只影响宏观模拟盘；**不会**把主引擎切到宏观模型，也不会改 171257 的 active map/预测/主纸面持仓。主 D-01 纸面/线上仍是 171257。
- 要接主账本/服务 forecast（宏观模型进入主决策）需要另做：推理接口与版本、时间对齐、风险/回退、与 171257 的对照与验收；本轮**未做**。
- 即使宏观模拟盘 warmup 为负、微调 ACCEPTED，也不改变线上验证门结果：统一模型仍是 4h/8h/12h active（171257 快照）/12h/24h（172623 复跑）那套结论；65% 目标未达在 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)。

## 8. 简化、限制与诚实口径

- **warmup 是历史回放**（14 天 ∩ test-safe 段），不是未来样本外；149 笔/9.34 万权益是回放成绩，**当前为负收益**，不能当作 7 天或上线后的收益；live 交易截至快照为 0 笔，7 天最终结果未知。
- **独立研究账户**：不与主 D-01 paper 混用、不真实下单、不保证收益；模拟成交简单（bar 收盘、16bps、无滑点/资金费/杠杆、10% notional、最多 8 仓、权益只随平仓变化），与真实执行/主 D-01 账本不同。
- 高置信阈值来自 val 20% 档（0.1928419），warmup 实际覆盖 31.10%（204 样本），与验证集目标 20% 不同——分布漂移；`highConfAccuracy` 必须与 `highConfCoverage/Samples` 同读；当前 51.96% 不是 65%。
- 微调门控 holdout 仅 **≤128 条**（按 entryMs 最后）；`beforeAcc/candidateAcc` 是历史 replay 的局部比较，`accepted ≠ 实盘更强`；自动/手动重训仍可能被 `rejected`；不保证“越用越强”，65% 目标仍未达。
- 自动微调需要 outcomes≥24、自上次新增≥24、间隔≥10 分钟；不是每 tick；7 天内可能多轮也可能很少。手动按钮可随时触发。
- 进程**不保活**：detached 运行，机器休眠/重启/进程被杀不会自动恢复；`endsAt` 后 `done` 退出，7 天后需重新上线/启动；新 run 重置本轮 live 账本/forecasts/outcomes/experience 并重新 warmup（evolution 历史保留）；中断的 pending 不续跑；`deploy.active=false` 是 paused（不新开仓、pending 仍结算、不退出）。
- 数据/模型限制同 [YUANSHI-MACRO.md](YUANSHI-MACRO.md)：不是完整新闻/政治库；1h 噪声大、24h 样本少；当前 7 天只部署 4h/8h/12h/24h；65% 未达；netMean 全负、低于 alwaysDown；GPU 只在 RTX 4060 Ti + torch 2.6.0+cu124 验证过。
- 状态/快照仅供参考；实时数据以 `<状态根>/state/yuanxi/macro/` 为准；`data/yuanxi-macro/live_snapshot/` 是 19:16Z 前后快照，非最终成绩。

## 9. 验证记录与复现（截至 2026-12-18 03:1x +08:00）

- 真实 7 天 run：warmup 656/656/149、equity 93,410.26 / −6.59%、acc 0.5213、hc 0.5196@31.10%（204）；第一轮微调 ACCEPTED（holdout 128；before 0.546875→candidate 0.695312；net −0.000499→+0.004794）；`ft-20261217-191516` 已切换为 deploy/status 的 modelVersion；`evolution` rounds=1/accepted=1/rejected=0。快照 `data/yuanxi-macro/live_snapshot/`。
- 测试：`python -m unittest discover -s tools/yuanshi_macro/tests -p "test_*.py"` → **20 tests OK**（macro 10 + `test_live.py` 10，离线 <1s）；D-01 全量 Node **444 / 443 pass / 1 fail**（Windows symlink 环境）；`tools` 端 UI 24/24、macro platform 12/12、quant-toolbar 1/1（以 lead/CI 最终复核为准；1.0.56 最新 CI 由 lead 推送后看）。
- 复现/只读检查：`python tools/yuanshi_macro/live.py status --json --state-dir <root>`；`live.py smoke --device cuda` 只读最近 bar 预测，不写 ledger/forecasts；`node scripts/yuanshi-macro-train.mjs status`。
- 1.0.56 的安装包/更新记录、与 1.0.55 的关系见 [RELEASE-NOTES-v1.0.56.md](RELEASE-NOTES-v1.0.56.md)；发版流程见 [RELEASING.md](RELEASING.md)；无 GPU/CPU 与回退见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。
