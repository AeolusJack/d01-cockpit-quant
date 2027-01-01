# 2026-12-18 宏观模拟盘问题记录

> **2026-12-18 1.0.58 后续**：当前 `engine=macro` 已部署 full v2 `ys-macro-20261218-081830`（341 维 / 440,354 参数；阈值 `.20618413`）；旧 loop（base 代码、pid 12580）08:25:37Z 停，新 run 08:25:39Z 起（pid 42032，ends 12-25 08:25:39Z），warmup 历史回放 656/176、eq 100,886.86（+0.89%）、acc 59.15%、hc 66.39%@36.74%（241，含训练见过段，非干净未来样本外）；主纸面 0 交易；实盘未启用。详见 [YUANSHI-ALL.md](YUANSHI-ALL.md) 与 [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md)。本文其余为 1.0.56/1.0.57 事故与修复记录，历史保留。

> **2026-12-18 1.0.57 后续（覆盖本文中“不接主引擎/不改主纸面”的表述）**：1.0.57 已把宏观模型接成 D-01 主引擎 `engine=macro`；当前主 config 为 `engine=macro, timeframe=4h, mode=primary, autoFallback=false, fallbackEngine=flat, stalePolicy=flatten`，主纸面已 reset 为 100,000 并运行（paper，非实盘）；实盘尚未启用（无交易所密钥）。独立 7 天模拟盘/门控微调仍在跑，模型版本区现同时显示统一模型与宏观组。本文其余内容保留为 1.0.56 事故记录（live 边界 1ms、`finetune-once` 覆盖 run.json、旧 refresh 警告）；1.0.57 的接入与限制见 [RELEASE-NOTES-v1.0.57.md](RELEASE-NOTES-v1.0.57.md) 与 [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md)。
> 涉及版本：桌面 1.0.56 / `tools/yuanshi_macro/live.py`（YS commit 见文末）。用户当时看到两条提示：
> `最近错误: refresh warnings: perp 4h BTCUSDT: DataError: GET failed...` 和 `微调被拒绝，保留当前版本 · 原因: rejected: candidate did not beat current on independent rolling holdout`。

## 结论

两条提示都不是“模型训练失败”。它们和另一个更关键的问题有关：**第一轮 7 天 loop 运行了约 11.5 小时，但没有产生任何 live 预测**，所以没有新的经验样本，微调只能在旧的 656 条 warmup 经验上重复比较。

1. **refresh warnings 是瞬时抓取失败，且错误未被清除**。`live/log.jsonl` 里只有 `2026-12-18T03:00:50Z` 一次 `refresh_warn`（6 个行情/资金费率请求在重试 4 次后失败）；之后抓取恢复。loop 每次 tick 开头没有清 `lastError`，于是这条 transient warning 在“最近错误”里停留了几个小时。Binance 行情/代理现在实测可用；loop 在刷新失败时继续用缓存，不会退出。
2. **真正的问题：live 边界的 entry 时间差 1ms，匹配不到数据行**。Binance K 线的 `close_time` 是 `open + tf − 1ms`，数据集的 `entry_ms` 取的是 `close_time`（例如 04:00Z 收盘的 4h bar 是 `03:59:59.999Z`）；而 live tick 的 UTC 边界 `E` 是 `04:00:00.000Z`。`build_rows` 用 `searchsorted(entry_ms, E)` 精确匹配，永远找不到，于是 `live/log.jsonl` 里出现 2807 条 `boundary 4h|1 ... no bar row yet in dataset -> will retry`，`live.forecasts=0`、`experienceSamples` 一直停在 656。warmup 用的是数据集里的 `entry_ms`，所以 warmup 正常。
3. **微调被拒绝是门控按设计工作，但当时的比较不可靠**。06:32:21Z 的那轮是手动 `--finetune-once`（按钮/CLI；`live/run.json` 记录 `finetune_once=true`）：`samples=656`、`holdout=128`，与 19:15:14Z 第一次晋升时完全相同（因为没有新 live 结果）。当前模型 `ft-20261217-191516` 正是用这个 128 条 holdout 选出来的（holdout beforeAcc 0.695312），候选在同一批数据上训练其余 528 条 + replay，holdout 只有 0.625，被拒绝并保留当前版本。这不是“训练坏了”，而是**没有新数据 + 同一个 holdout 被重复用于选择**，当前模型在 holdout 上偏高；门控拒绝退化是正确行为。
4. **附带 bug：`--finetune-once` 会覆盖 `live/run.json`**。`cmd_run` 在判断 `finetune_once` 之前就写了 `run.json`，06:32 的手动微调把 loop 的 `run.json` 改成了 `pid=32116 / startedAt=06:32 / finetune_once=true`。这会让 `readMacroStatus` 把 `liveRunning` 判成 false（实际 loop 35372 仍在跑），`live-stop` 也可能去停一个已退出的微调 pid。已修：`finetune_once` 只写 `finetune_start` 日志，不再碰 `live/run.json`；手动微调验证后 `run.json` 的 pid/startedAt/endsAt 保持 loop 的值。

## 修复与验证

- `process_live_boundaries`：入口时间改为 `entry_ms = int(E) - 1`，`exit_ms = entry_ms + tf_ms`；`pending`/forecast 的 `entryMs` 同步。用当前缓存验证：
  - 04:00Z 的 4h 边界：旧 `E` 命中 0 行，`E-1` 命中 4 行（4 品种）；临时 state 上跑 `process_live_boundaries` 生成 4 条 live 预测（`entryMs=1797566399999`、`exitMs=1797580799999`，即 03:59:59.999Z → 07:59:59.999Z）。
  - 00:00Z 的 4h/8h/12h/24h 边界：`E-1` 各命中 4 行。
  - 下一个实时边界为 **2026-12-18T08:00Z**（本地 16:00，grace 到 08:03Z）：4h 与 8h 会生成 live 预测；4h 在 12:00Z 左右结算、8h 在 16:00Z 左右结算（以 loop 实际 tick 为准）。
- tick 开头清 `lastError`：下一次成功 tick 即清除旧的 refresh warning；失败/异常仍会写。
- `finetune_once` 不再写 `run.json`；06:44:50Z 手动微调后 `run.json` 仍为 `pid=12580 / startedAt=2026-12-18T06:44:22Z / endsAt=2026-12-25T06:44:22Z / finetune_once=false`。
- 验证后重启了 7 天 run（旧 loop 通过 `stop.flag` 优雅退出，ticks=1088；旧状态归档在 `C:\deepseek-harness\macro-live-incident-20261218`）：
  - **新 run**：`2026-12-18T06:44:22Z → 2026-12-25T06:44:22Z`（本地 12-18 14:44 → 12-25 14:44），pid **12580**，`state=running`、`lastError=null`；模型 `ys-macro-ft-20261218-064452`（06:44:50Z 手动门控微调 accepted：holdout `beforeAcc 0.703125 → candidateAcc 0.703125`，netMean `0.00406554 → 0.00562085`，acc 平手看 netMean；deploy 已切到 `models/ft-20261218-064452.pt`）。
  - 新 run 的 warmup（用 `ft-20261217-191516`，历史回放）：window `2026-12-04T07:59:59Z..2026-12-18T03:59:59Z`，**656 forecasts / 656 outcomes / 96 trades**，equity **100,000 → 99,691.57（−0.3084%）**，overall acc **56.10%**，highConf **57.76% @17.68%（116 条）**，experience 656。**warmup 是回放；ft 模型见过其中部分段，不代表未来准确率。**
  - `evolution.json` 保留历史：accepted 2 / rejected 1（19:15 接受、06:32 拒绝、06:44 接受）。当前 live 预测/结果仍为 0，等 08:00Z 边界；之后每 4h/8h/12h/24h 边界预测、到期结算；自动微调需新增 outcomes≥24 且距上次≥10min 才触发（约 12 小时量级），手动按钮/`finetune` 可随时试。holdout 仍是最后 ≤128 条经验（会随新结果滚动），样本小、`accepted ≠ 实盘更强`、不保证越用越强。

## 仍未改变的限制

- 这是**独立的元始宏观研究模拟账户**，不改主 D-01 paper 账本、不改线上 171257、不接主服务 forecast；不真实下单；不保证盈利。
- 模型整体/高置信度仍远未达到 65%；warmup 负收益，7 天最终结果未知。
- 机器休眠/重启/进程被杀不保活；7 天后需重新启动；新 `run` 会重新 warmup 并重置本轮 live 账本/预测/经验（`evolution.json` 保留）；中断 pending 不续跑。

## 复现/检查

```powershell
# 当前 loop 状态
python C:\deepseek-harness\repos\Project-YUANSHI\tools\yuanshi_macro\live.py status --json
# 或
node scripts\yuanshi-macro-train.mjs live-status --json
# 日志（找 boundary 是否已出现 forecasts，而不是 no bar row）
Get-Content C:\Users\peng\.dsh\d01-quant\state\yuanxi\macro\live\log.jsonl -Tail 20
```

修复提交：D-01 `0807729`（事故记录/文档）、YS `78764d3`（`live.py` 修复）；此前基础功能为 D-01 `c2d2c5e` / YS `d61988d`。修复后的 `live.py` 已同版本重建进 1.0.56 安装包（最终 exe 115,495,479 字节 / SHA-256 `6D219D50…9300`），桌面/下载/Release 已替换、本机已静默重装；旧构建 `B202F376… / 115,492,059` 仅保留在历史说明。
