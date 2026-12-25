# D-01 Cockpit v1.0.65（已被 1.0.66 取代）

> 1.0.65 修复了 1.0.64 的全市场激活 bug 并完成当时的 paper 切换；1.0.66 已包含其全部修复并新增模型生命周期/v3 live/双轨/人话决策链/演化 v2/排序/热力图/开关/菜单。请用 [RELEASE-NOTES-v1.0.66.md](RELEASE-NOTES-v1.0.66.md)。

# D-01 Cockpit v1.0.65 — 全市场一键接入真实切换 bug 热修 + 已完成你点的「全市场 v2 → 用于模拟盘」

2026-12-18 · Windows x64 · **重要：1.0.64 的“用于模拟盘”对全市场 v2 会失败（部署 wrapper 丢 entry）；1.0.65 修复并已实际完成 paper 切换。请以 1.0.65 为准。**

## 1. 发生了什么（如实）

19:56:50、19:59:57、19:59:59 三次 `activate`（target=paper，version=`ys-macro-fullmarket-20261218-102343`，controlMode=model_primary，confirm=true）来自新 UI 的「用于模拟盘」点击，触发 `activation_failed: Cannot read properties of undefined (reading 'version')`（steps 已执行 `stop-session → stop-loop → flatten`）：

- 根因：`packages/d01-quant/index.js` 的 `modelActivationDeps.deployFullmarket` 写成 `(entry, opts) => deployFullmarketModel({ stateRoot, env, ...opts })`，**漏传 `entry`** → `buildFullmarketDeploy` 读 `entry.version` 抛错。1.0.64 的 100+ 单测/集成测试都 mock 了 `deployFullmarket`，没有覆盖真实 index wrapper（**测试盲区**）；真实 1.0.63 之前的旧 macro 切换走的 `deployMacro` 正常。此前任务报告“未真实执行 activate”属实，但也没在真实 index 上跑通全市场按钮；**这是我们的 bug**。
- 后果：`stop-session/stop-loop/flatten` 已执行 → **AMZN 多 0.03 @260.18 被真实平仓 @260.65**（OKX reduceOnly，订单号 4197411641431568385；实现约 +0.01 U，手续费约 0.0039；账户现 5.98 U、**无持仓**）；旧 loop pid 40192 停止；rollback 恢复 deploy/config/session（`restored.loop=false`，新 macro loop 未存活），产生新的 live session（空仓、无 loop）。
- 修复：`deployFullmarket: (entry, opts) => deployFullmarketModel({ stateRoot: stateRoot(), env: process.env, entry, ...opts })`；新增 `tests/yuanxi-activation-wiring.test.mjs`（2/2：wrapper 必须转发 entry；orchestrator 调 `deployFullmarket(entry,{target})`），防再次漏。`bundle --check` 通过。

## 2. 已按你原本意图完成：全市场 v2 → 用于模拟盘（paper）

20:05:35 在 1.0.65 上 `POST yuanxi/models/activate {version:'ys-macro-fullmarket-20261218-102343', target:'paper', confirm:true, flatten:false, controlMode:'model_primary'}` → **ok:true**：

- **config**：`trading.mode=paper`、`liveEnabled=false`、`engine=macro`、`control.mode=model_primary`、`universe=172`、`leverage=10`、`autoFallback=false`、`fallbackEngine=flat`、`stalePolicy=flatten`；
- **deploy**：`ys-macro-fullmarket-20261218-102343`、172 symbols、modelFamily=fullmarket、liveLoop=fullmarket、target=paper、ckpt `fullmarket-state\research\fullmarket_ckpt.pt`、threshold 0.14326604；
- **loop**：fullmarket pid **6420**（env python 33888）alive；`fullmarket/live.py --loop`；20:06:12Z refresh 12:00 边界（latestClosed 11:00Z/tail 12:00Z；fullmarket-live-data）；20:06:24Z 首 tick：**688 forecasts / highConf 23（long 205 / short 483）**，next 16:03Z（本地 00:03）；无 `--macro-state-dir`（避免 cache\cache）；
- **session**：new run `09fd7761-d86f-48af-b328-fe70d06da1d0` running，baseline 5.98、equity 5.98、trades 0、opens 0、positions 0；paper 账本、**不会下真实订单**；
- **真实账户**：OKX positions `[]`、balance 5.9801、available 5.9872；无持仓；AMZN 已因你 19:59 的点击在失败前平仓（不是新开；不是 live 切换）。
- **当前 1.0.65 安装运行**：PID 38620、CDP 9246；1.0.65 exe 见资产。截图 `35-fullmarket-paper-active.png`（元始 active=fullmarket v2/172 标的/172-172）、`36-trace-fullmarket-paper.png`（模型为主 + data_degraded）。
- **重要限制/当前 paper 不交易**：D-01 侧的行情质量是全池 `degraded`（OKX 永续 1h 拿不到 → 现货/腾讯日线替代；`instruments 153/172`），`risk.blockReasons` 含 `data_degraded` → 所有新开仓 `blocked/data_degraded`；trace 也显示 `model.valid=false`（BTC 4h 低置信/未过阈值，`有效 0/172` 面板）。**全市场 loop 已产出 688 forecasts/23 highConf，但 D-01 因数据降级把入场全部拦住；paper 目前是“已切换、未交易”状态，不是赚钱/参与成交。** 下一步需要修 D-01 全市场数据路径：优先用 OKX SWAP 1h bars（与 collector 一致）/或对 model-covered 标的用 fullmarket live data bars + 重新评估降级闸门与预测映射；不能靠关掉风控来“让它交易”。如你更想恢复旧 full live：rollback/activate 旧 081830（当前无持仓、无 AMZN），但会离开你点的 paper/全市场。
- 本轮同时保留 1.0.64 全部功能：运行控制占位符/对齐/实时/手动平仓计数（已实测 trades=1/opens=2/positions=1 在旧 session；新 paper session 0/0/0）、实时决策链/思维链（元始页；五段+ring ≤300/24h+只读 JSON）、数据生命周期（5min 采样/retention/rollup/gz/备份/存储卡；默认 state 已 apply + memory_lineage 膨胀根因修复 116MB→32.5MB）；见 `RELEASE-NOTES-v1.0.64.md`、`DATA-RETENTION.md`、`MODEL-TRACE.md`、`UI-REVIEW.md`、`YUANSHI-UNIFIED-SYSTEM.md`。**1.0.64 的 fullmarket 激活 bug 由本版修复；1.0.64 视作被 1.0.65 取代。**

## 3. 资产 / 验证

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.65.exe` | 115,916,852 | `EFABC38DB9DEBE6E4A9A55DD9AAAA9AE89CC05740D9131F471FE4ADF52F8F0FB` |
| `D-01-Cockpit-Setup-1.0.65.exe.blockmap` | 121,633 | `E09AB467C5D5476364C9161666DE4ACBEA464F48135B707B9E3AE68B5DF60C19` |
| `latest.yml` | 356 | `58A954A9D6BE4990912EED563D1E64DA7FA8BD7E248ECF3F6A437417BEEC8E89` |

latest.yml sha512 `ECQXReB8PciXsKHFxkhN2kdMuCSz+thf/ETkCDXFq5WwmIG83EiDBpK+4I/9fUbRsJubDlDEIt6+vc9S36RpJA==`，size 115916852，releaseDate `2026-12-18T12:04:44.195Z`。桌面/下载放 1.0.65；1.0.63 保留；1.0.64 被取代。
**测试**：wiring 2/2；lineage 3/3；目标 72/72；全量 1.0.64 时 614/613/1（旧 Windows symlink）；本版仅 index wrapper + test，bundle unchanged (988,735 chars)。默认 state 变化：retention apply（备份）、lineage 修复（备份 116MB）、AMZN 平仓、paper 切换/deploy/新建 paper session/loop、deploy is 172; config now paper. **没有真实新开仓**。

## 4. 下一步（我建议，等你定）

1) **保留当前 paper/fullmarket v2**，我修 D-01 全市场数据源：OKX SWAP 1h bars（crypto/stock/etf/commodity 172）、instruments 补齐 172、`data_degraded` 判定按实际标的/来源细化、预测映射核对 highConf 23 的 trace；修好后再让 paper 真正按模型跑（仍 paper，不碰实盘）；或
2) **回滚旧 full live**：当前空仓、无 AMZN，可 activate 旧 081830 target=live 恢复旧 4 币 loop（仍有旧模型无 edge/65% 未达，且我们刚发现 1.0.65 之前 loop/rollback 问题已修）；或
3) 仅保持 paper/全市场但不再下单（现状），等数据路径修复。**未经你确认我不会把 paper 切回 live，也不会再下真实订单**；AMZN 已平，不会再自动恢复。
