# D-01 Cockpit v1.0.75（已被 1.0.76 取代）

> 1.0.76 修复运行控制实盘权益对齐，并新增当前限制/如何放开提示。见 RELEASE-NOTES-v1.0.76.md。

# D-01 Cockpit v1.0.75 — 多空均衡/对冲辅助 + 加密 vs 美股市场权重/配额 + 固定名义仓位（几 U–几万 U）+ 固定名义/均衡拨盘

2026-12-18 · Windows x64 · **1.0.75 取代 1.0.74（1.0.73/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 为什么之前“全是空单、crypto 居多”

- **没做多空均衡层**：`model_primary` 只按模型 conviction 排序（原顺序=universe），top 信号恰好全是空；`maxSameSide=10` 太宽，6 仓全空也没拦。crypto 有 94 个标的（US 股票+ETF 64+8），空头信号多，自然全开 crypto；`maxPerMarket=8` 也没触发。
- **1.0.75 新增 `quant/balance.js`（多空/对冲/市场分配辅助层）+ 拨盘 + 面板**；并加固定名义仓位。**不覆盖模型方向、不凭空造反向信号、不动已有仓**；只影响新开。

## 2. 多空均衡 & 对冲辅助（可拨盘）

- 计算：`多/空名义`（按现价 mark×qty）、`净敞口% = |多名义−空名义|/权益`、`单边占比% = 同向仓数/总仓数`、`市场持仓数 = crypto/us/other`。
- 规则（默认值，均可拨）：
  - `maxSideSharePct=70`（≥`minBalancePositions=4` 仓后生效）：同方向占比 ≥70% → **该方向新开被拦**（`balance_side_share`）；
  - `maxNetExposurePct=60`：|净敞口| ≥60% 权益 → **只拦继续扩大主导方向的新开**（`balance_net_exposure`）；反向对冲/减仓不受限；
  - 反向（对冲）候选：若当前净空，做多候选 `isHedge=true` → **conviction +0.05**（`hedgeBoostPct=5`）且仓位 ×`hedgeSizeMultPct=100%`；净多时做空同理；**没有反向信号就不会硬开多**，只是停止加空（不制造假对冲）；
  - 对冲可以超出单市场配额（它降低净方向风险），同向不行。
- 当前真实（`/playbook` 估算，旧快照+当前时间）：多 0 / 空 6、净空 **82.7% > 60%**、空头占比 **100% > 70%**、crypto 6/9、us 0/9、other 0/5 → 新空（EIGEN/FLOKI 等）被 `balance_net_exposure`；BTC/AAPL 等若出现有效多头信号 → `isHedge=true`、+0.05、按对冲额度放行；当前它们 conviction=0，没信号，不强行开多。**已有 6 个空单不会自动平/反手**——这层只管新开；要立即降单边，只能手动平/减部分空或等反向信号后加对冲。
- 拨盘：`balanceEnabled`、`maxSideSharePct`、`maxNetExposurePct`、`minBalancePositions`、`hedgeBoostPct`、`hedgeSizeMultPct`（6 个）。面板显示多/空数、净敞口、单边占比、市场计数/上限、权重、对冲加成及每标的实际动作（对冲/均衡拦）。

## 3. crypto vs 美股（us）/其它：按权重×概率选，设市场配额

- **排序分 = conviction（概率强度）× 市场权重 × 对冲加分**：默认 `cryptoWeight=1.0`、`usWeight=1.1`、`otherWeight=0.9`；engine 在开仓前按分数从高到低排 `updates`，优先开“加权概率最高”的标的（不是按字母/universe 顺序）。
  - 例：同为 conviction 0.70，US 分 0.77 > crypto 0.70 → 先开 US；美股没有有效方向时仍可开 crypto（不是硬性只开美股）。
- **市场配额**（同向新开上限 = floor(maxPositions×占比)，对冲豁免）：`cryptoMaxSharePct=70`、`usMaxSharePct=70`、`otherMaxSharePct=40`；现 crypto 6/9（maxPositions 当前被调到 13，70%×13=9）、us 0/9、other 0/5；超过 crypto 配额后同向 crypto 新开被 `market_quota`，US/other 仍可、反向 crypto 对冲可（若真出现多头信号）。
- 拨盘：`cryptoWeight`、`usWeight`、`otherWeight`、`cryptoMaxSharePct`、`usMaxSharePct`、`otherMaxSharePct`（6 个）。权重只影响“选谁/先开谁”，不是收益承诺；概率来自模型 conviction。

## 4. 小/中/大资金：固定名义拨盘（几 U–几百 U–几千 U–几万 U）

- 新 `sizing.manualNotionalUsd`（拨盘「固定单笔名义（0=按百分比）」；0=按现有 auto/手动%目标；>0=目标名义就是这个 U 数，**自动模式也生效**；再乘时段/对冲等乘数；手动/固定模式不受 auto 的 riskHardCap 限制，但仍受单标的/总敞口/流动性/最小名义/交易所步长约束）。
- 范围 0–1,000,000U（步长 100，数字框可填任意）；例：50U（1000U 账户）、500U（1 万 U）、5000U（10 万 U）、50000U（100 万 U）都能设；大资金不会因“30% 上限/50U 目标”被卡死；小资金也可 5–50U（受 minNotional 缩放/交易步长）。
- 测试覆盖：`sizeEntry` 1000U/50U、10000U/500U、100000U/5000U、1000000U/50000U 都能按固定名义；10U 账户要 500U 时被 gross cap（15U）截断并标 `cappedBy:gross-cap`（没有无限放大）。
- 拨盘：`manualNotionalUsd`（1 个；在「多空均衡 / 对冲 & 市场权重 & 固定名义」组）。

## 5. 实现/热生效/可见

- `balance.js` 纯函数 `evaluateBalance`：tick 内先按 playbook 调整 conviction，再算 balance（开仓前静态拦），再 `updates.sort(score)`；进 `paper.step` 前把 `sizing.balance` 传入，**同 tick 连续开仓时 paper.step 每次都按当前 state.positions 重新算**多空占比/净敞口/市场配额（`hedge` 豁免配额/同向）；所以不会一 tick 全开 6 个空（从前 3 仓后第 4 个同向会被拦；本次现有 6 空是旧仓，不追溯）。
- `snapshot.balance` 返回（实时）；`/playbook` 兜底包含 balance（会话/快照无新 tick 时估算）；UI「时段与形态辅助」下方显示 `data-balance` 多空/市场/对冲行，perSymbol 辅助动作加 `均衡拦(...)/对冲信心+.../对冲仓×...`。
- API `/controls/apply` 接受 `balance:{...}` 与 `sizing.manualNotionalUsd`（clamp）；`/controls` 返回；下一 tick 热生效；无需重启/重开仓；不动已有仓。
- 测试：新增 `tests/balance-allocation.test.mjs` **5/5**（6 空 crypto 时新空被净敞口拦、反向多获 +0.05、US 多 hedge 允许；市场配额 crypto 满后拦同向、US 权重 1.1；空仓排序 US>crypto>other；固定名义 50/500/5000/50000 与 10U 被 gross cap 15U；engine/paper/API/UI 接线与 13 拨盘）；全量 1.0.75 前 **714 tests/712 pass/2 fail**（唯一既有 Windows symlink + `fullmarket-paper-data` Binance fapi 418 外部 IP banned）；完成 balance 兜底后 `bundle` 1,193,074 chars、与实际 UI 已验；`playbook` 4/4、`profit-lock` 3/3、risk-controls 7/7 仍过。

## 6. 当前真实状态（约 00:06 本地）

- 安装运行 1.0.75：PID 38448、CDP 9297；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary。
- **你在约 00:05:17 重新启动了 live run**（`session.status=running`, `startedAt=00:05:17`, `desired=running`, `stopReason=null`）；新 run 目前 `opens=0/trades=0/partialCloses=1`；旧 6 个真实空单仍在（DOT1/ETHFI1/FARTCOIN3/ICP0.2/EIGEN24/FLOKI100000），旧快照 equity 5.94；**我未自动重启/未平仓**；快照是新 run 前的旧 tick，`/playbook` 兜底用旧快照+当前时间估算 balance/时段；下个 tick 才刷新 `snapshot.playbook/balance` 并真正应用新开规则。
- 当前拨盘：`maxPositions` 被调到 13（market caps crypto 9/us 9/other 5 可见）；`maxHeatPct` 等其余值以 `/controls` 为准；`positionMode=manual/0.30`、`profitLock` on 20/50、`playbook` 默认 on（现 Fri? 本地 00:06 周六 Asia/Shanghai → 周末模式生效；US 周五 11:06 ET 已过 11:30？10:06? 实际以面板为准）；balance 默认 on 70/60/4/+5/100%、weights 1/1.1/0.9、caps 70/70/40；`manualNotionalUsd=0`。
- 当前 6 空 crypto：净空 82.7% → **新空被拦**；没有有效多头信号 → 不会硬开多；若你希望马上对冲，只能等合格多头信号（会更优先/获 +0.05），或手动平/减空仓；若要允许继续加空，可把 `maxNetExposurePct`/`maxSideSharePct` 调高或关闭 `balanceEnabled`（不推荐无脑放宽）。
- 未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变；不保证盈利。

## 7. 资产

exe **116,135,420** / SHA-256 `E0212AFA44E2397BE10D02853B1028375807A4BE1CA0AE222A35C3CA02CC41B3`；blockmap 121,860 / `BC0CCF7B7D0F22082F9B09CB6A01BB966877A22D762033EA754E9D48B85501F8`；latest.yml 356 / `2C547AB28B90D805A11F3DA358EBB870F5596E4AE4DB9D232325B8AC53A908E7`；sha512 `NIE3W1NJ4NxJVMonKHwJ4EntqeHFXg/9V/fDvV9FftwQKzDD+gCcB7wuC1EZkz7cZjPXMeq7tOq1G+lrPH1sZw==`；releaseDate `2026-12-18T16:05:24.448Z`；桌面/下载 1.0.75；1.0.74 及更早保留；1.0.64 撤回。
截图 `docs/demo/50-balance-hedge-market.png`（balance 行 + 多空/市场拨盘）。
