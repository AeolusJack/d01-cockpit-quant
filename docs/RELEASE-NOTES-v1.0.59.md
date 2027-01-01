# D-01 Cockpit v1.0.59

2026-12-18 · Windows x64 安装版（应用内更新）

回答“现在支持主动积累数据自进化吗”：**预测→结果→经验→自动门控微调→部署→主引擎/实盘下一边界使用**的链路已经支持；1.0.59 补上了一个关键缺口——**full 模型的外部特征数据现在会主动刷新**（之前 live loop 只刷 perp/spot/funding，宏观/额外宏观/衍生品/DVOL/1h 上下文会停在启动快照）。

## 安装与更新

- **已装 1.0.58**：标题栏「发现新版本 v1.0.59 · 点击更新」→ 下载 → 自动重启；实测 08:57:25 下载 100% → 08:57:26 installing → 已安装 1.0.59；随后用 CDP 重启（端口 9223；旧 9222 被前一个进程占用/僵死）PID 580。
- **最终资产**：

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.59.exe` | 115,535,032 | `7377C8F47A290F6DB09028A1CDCAAB4E696A11C5D420A55BDC5185E54F7638AF` |
| `D-01-Cockpit-Setup-1.0.59.exe.blockmap` | 121,323 | `64681D0DA2B5D80F85C476495EC18CB82B2E9C8F97D2E67CC11B43D78C71681B` |
| `latest.yml` | 356 | `933028400F28B50EE0B6CD5B110DD9BA1A9D5D579C6D00D341F9FF0D406DECCD` |

latest.yml sha512 `WznUB8zYO2UtumCH+pv0aKYn/BS/qyx80TnyUE1865jISwQmyLxWnTvJlKMxuyABxz32koEl4Z5xyO8oGOlrpQ==`，size 115535032，releaseDate `2026-12-18T08:56:38.414Z`。桌面/下载已放最终 1.0.59；v1.0.58 Release 保留。

## 1.0.59 改了什么

- **主动数据刷新（full 模型）**：`live.py refresh_full_data`：
  - 每个 4h/8h/12h/24h 边界：强制刷新未覆盖的上下文 tf（当前部署 4 个 profile → 只刷 **1h perp+spot**，每品种），保证多周期上下文不再停在上次启动。
  - 任一 `macro_daily.json / aux_daily.json / policy_daily.json / full_extra.json` 缺失或 mtime **> 6h**：先 `build_daily_tables(force=True)`（19 基础 Yahoo/FNG/稳定币/hashrate/Federal Register 6 词），再 `build_full_tables(force=True)`（额外 10 Yahoo + Binance OI/多空比/taker + Deribit DVOL BTC/ETH）；`full_extra` 依赖宏观日期，所以任一过期两者都重建；失败非致命，保留旧缓存继续，下一边界重试。
  - `build_full_tables(force=True)` 现在把 `force` 传给额外 Yahoo 与 24h perp bars；Binance futures/data 与 Deribit DVOL 每次构建直连 HTTP。
  - 仅 full/full-no-cn ckpt 调用；base ckpt 不调用。warmup 与每个 due 边界在 `build_eval_dataset` 前调用；错误写 `full_refresh_warn`/`runtime.lastError`，下一 tick 清空。
- **实测（默认 state）**：新 loop 09:02:13Z 启动，warmup 首轮触发 `full_refresh`（09:06:28Z）：`ctxTfs=["1h"]、refreshedDaily=true、refreshedFull=true、staleDaily=true、staleFull=false`；`macro_daily.json` 更新到 17:04:44（本地）、`full_extra.json` 更新到 17:06:28；**1h perp 4 个品种在 warmup 批里失败 4 次（429/超时重试后；旧 1h 缓存继续用，未阻塞；下一边界重试）**；`full_refresh_warn count=4`，随后 warmup 正常完成。**首轮 daily+full 重建+重试耗时约 4 分钟**（09:02→09:06）；之后 6h 内边界只刷 1h（通常 10–30s；如 429 则用旧缓存继续）。
- **测试**：新增 `tests/test_live_refresh.py` 9 条（mock，不联网）：缺失→1h perp+spot(force)→daily(force)→full(force)；新鲜(<6h)只刷 1h；7h 重建；3h49 不重建；只 full_extra 缺失也重建两者；context tf 覆盖；错误不抛/旧缓存保留；`_ckpt_is_full`；`build_full_tables(force=True)` 的 force 传递 + futures/data 直抓 + DVOL。Macro Python 全量 **39 tests OK**。

## 自进化：当前到底支持到哪一步

**已支持（自动、不需要你操作）**

1. **积累**：independent macro loop 每个 4h/8h/12h/24h UTC 边界用部署模型给 4 品种出预测（高置信与非高置信都记录）→ 到期结算写 outcomes → 全部 resolved 结果写 `experience/experience.jsonl`；full 模型的数据源按上面主动刷新。当前 full 新 run（09:02:13Z→12-25 09:02:13Z，pid 40192）warmup 后：656 forecasts/outcomes、176 trades、equity 100,886.86（+0.89%）、acc 59.15%、hc 66.39%@36.74%（241）——**历史回放，且 full 训练见过部分重叠数据，不是未来样本外、不是 65% 达标**；`liveF=0`，下一 12:00Z（本地 20:00，grace→约 12:03Z）开始 live。
2. **自动门控微调**：当 `outcomes≥min-experience(24)`、自上次后**新增 outcomes≥evolve-every(24)**、距上次进化≥10 分钟、deploy active → `evolve_once`：holdout=最后 ≤128 条经验（不参与训练）；训练=其余经验+最近 512 条 test-safe replay；候选=全部 seed 微调（AdamW lr2e-4、1 epoch、batch256）；**holdout acc 严格更高（平手看 netMean）才晋升** → 保存 `ft-*.pt`（继承 full 的 featureSet/modelSize）、更新 `deploy.version/modelPath`、写 `evolution.json`；否则拒绝保留当前。
3. **生效**：晋升后主引擎下一 tick 重读 deploy+forecasts；live loop 下一次边界用新版本；主纸面/实盘下一次边界/下一 tick 自动使用；**无需手动重装**。手动「微调模型」按钮/CLI 也可随时触发同一门控。
4. **当前进度**：`evolution.json` accepted 2 / rejected 1（3 轮历史）；当前 full run 还没有新的 live outcomes（warmup 经验 656，`evolve_base=656`，`last_evolve_ms=None`）→ 自动轮尚未触发；按当前边界，预计**约 12-19 12:00 本地前后**累计到 24 个新 outcomes 时首次自动尝试（状态驱动，可能延后/拒绝；exact 以 `live/log.jsonl` 的 `evolve_trigger` / `evolution.json` 为准）。手动微调随时可点。

**还没有/边界（如实）**

- **不是实盘成交反馈闭环**：experience/微调来自 **loop 自己的同信号 1-bar 模拟结果**（含 16bps 假设），**不是 OKX 实盘成交、滑点、手续费、真实仓位**；实盘成交尚未回灌 experience。所以“在赚钱过程中持续提升”目前是“市场结果学习 + 自动门控微调”，不是“用你的真实成交学习”。这是下一步。
- **不会自己重新训练 base**：自动的是经验回放微调（门控），不是自动从头训练 full/base；重训仍要手动/计划任务。
- **不会自动续跑 7 天**：loop 到 endsAt `12-25 09:02:13Z`（本地 17:02）`state=done` 退出；实盘会话到约 `12-25 16:35 本地` 或 -50%/手动停止；到期后需重新启动；应用需保持打开（live 会话 tick 在应用内），loop 独立但不保活机器休眠/重启。
- 65% 未达、netMean 仍负、不保证盈利；holdout ≤128 条、accepted ≠ 未来更强。

## 当前运行状态（2026-12-18 17:08 本地 / 09:08Z）

- **实盘会话**：`runId=47df0075-1b3c-416f-9c9d-9163cf1962a8` running（16:35:56Z 起，7 天，-50% 上限，baselineEquity 5.98）；`venue.live=true, shadow=false, simulated=false`；`reconcile.ok=true`；0 订单/0 交易/0 持仓；OKX 权益约 5.9788 USDT。**截至 17:08 本地无真实订单**；下一 20:00 本地边界 full 高置信（`|p−0.5|≥0.20618413`）才可能开仓；小账户 BTC/BNB 最小名义约 4.46/4.32 U，可能被跳过/拒单；ETH/SOL 更可能；可能亏损全部。
- **独立 loop**：pid **40192**，09:02:13Z→12-25 09:02:13Z，full `ys-macro-20261218-081830`，threshold .20618413，warmup 656/656/176，ticks 4+，`lastError=null`，next 12:03Z。
- 桌面 1.0.59 已安装并运行；7 天 loop 重启只影响独立模拟账户（warmup/经验重置；evolution 历史保留），**不影响实盘会话 runId**（已确认 resumed）。
- 实盘/主纸面真实成交、滑点、手续费仍未回灌 experience；实盘交易安全由用户承担；65% 未达、不保证盈利。

## 相关文档

[YUANSHI-ALL.md](YUANSHI-ALL.md)（全量模型/术数/对照/限制）· [YUANSHI-MACRO-LIVE.md](YUANSHI-MACRO-LIVE.md) · [RELEASE-NOTES-v1.0.58.md](RELEASE-NOTES-v1.0.58.md) · [RELEASING.md](RELEASING.md)
