# D-01 Cockpit v1.0.84（已被 1.0.85 取代）

> 1.0.85 修复自定义训练资金后盈利进度暴涨，并拆分运行台/自动训练页签职责。见 RELEASE-NOTES-v1.0.85.md。

# D-01 Cockpit v1.0.84 — 实盘终于能开仓（手数取整/结算/对账三处根因）+ 强制开仓阀门 + 多空对冲腿 + 自动训练启动资金（实盘资金 / 自定义 U）

2026-12-19 · Windows x64 · **1.0.84 取代 1.0.83（1.0.82/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 为什么实盘一直不开仓（根因 & 修复）

逐笔日志定位到 **4 个相互叠加的 bug**：

1. **订单账本记的是“取整前计划数量”**：强制/正常开仓计划 DOT qty **2.4912**；OKX 手数取整后实际发 **3 张（3 DOT）**；`settle()` 校验 `filledQty(3) > order.qty(2.4912)` → 抛 **“成交数量或金额待核对”** → 订单 `unknown`；下一 tick 又重试再 unknown → `pendingOrders` 永远非空 → `recovery.blocked=true` → 实盘新开全被拦。之前 FARTCOIN 单同理。
2. **reconcile 在订单未确认时把“多余 remote 仓”自动平掉**：订单 09:45:07 发出、09:45:10 成交；09:45:42 本地还没 settle 完，`reconcile` 看到 remote DOT 而本地账本没有 → 判为 `extra` → **auto-repair 把刚买到的 DOT 平掉** → 实盘又 0 仓；如此循环 “开→被自己对账平掉→再开”。
3. **逐笔成交历史偶发缺失**：OKX orderStatus 已 `filled`（qty=3、avgPx=.599）但 `fills-history` 返回空 → `refresh()` 抛 **“缺少逐笔成交”** → 入场/平仓单都变 unknown（DOT 多次 SELL/BUY 都是），继续卡 recovery。
4. **旧 order 的 `updatedAt` 每 tick 被 replay 刷新**：按 updatedAt 算“超时 10 分钟归档”永远不到期 → 旧单永久阻断（FARTCOIN / FARTCOIN d015… 3h+）。

1.0.84 修复：
- `venue-okx.marketOrder` 返回实际提交的 **baseQty = sz × ctVal**；`submitProposal` 在 ack 时把 `order.qty` 更新为实际值（并更新 reservedNotional）→ 新订单结算 `filledQty == order.qty`。
- `settle` 对旧订单允许 `filledQty ≤ order.qty × 1.75`（覆盖新开手数 nearest/next-up 的合法超量）；仍拒绝真正异常。
- `refresh`：当 `orderStatus.filledQty>0 && avgPx>0` 但 fills-history 缺失/不一致 → 用 **累计成交推断单笔 fill** 结算（`fillsInferred:true`，费用按订单费率推断），订单正常 `filled`，不再 unknown；订单状态/均价以 OKX orderStatus 为准。
- **reconcile 自动对账只在 `pendingOrders().length === 0` 时执行**：订单未确认期间绝不把远端可能属于该订单的仓位当 extra 平掉；等 replay/ack 完成再对账。
- `staleOrderIds` 改用 **createdAt** 计算超时（不再用被刷新的 updatedAt）；旧单 >10min 且交易所无该标的持仓 → orphan 归档；有仓仍保留阻断。
- 实测：DOT BUY **filled qty 3 entry .5966**，fillsInferred:true，error 空；live 实盘 **DOTUSDT long 3 ≈1.79U** 持仓出现；`reconcile:{ok:true, remote:1}`；`pendingOrders=0`；`recovery:{stale:0, blocked:false}`；`tickError:null`；session opens 3→4；后续 FARTCOIN 单已 orphan、旧 DOT unknown 全部 settlement 完成。**实盘确实开出了仓**。

## 2. 强制开仓阀门 + 多空都要有（不再无限等待 / 不再一边倒）

- 新 `quant/force-entry.js` + 拨盘组 **「强制开仓阀门 / 多空对冲腿」**（7 项，默认开启）：
  - `强制开仓阀门` on/off（默认 on）
  - `等待分钟` 默认 **15**：连续 afterMinutes 未达 `最少持仓数`（默认 **2**）→ 强制开 1 笔：选**可负担**（price ≤ `可负担价格上限` 默认 50U）的最佳候选；conviction 抬到门槛之上；移除该标的的信号/均衡软拦截；**硬闸门仍生效**（maxPositions/热度/冻结/对账/recovery；交易所手数/保证金/最小名义也仍生效，不会伪造成交）。
  - `多空都要有`（默认 on）+ `对冲触发最少同侧持仓` 默认 **1**：持仓 ≥1 且全多/全空 → 强制加 **小仓反向对冲腿**（`hedgeSizePct` 默认 30%，受单标的最小比例地板）；优先原模型反向/经典反向；没有时用可负担的最佳候选做均值回归对冲；反向计划**重新用 ATR 算止损/目标**（之前反向复用多头止损→paper.step 静默跳过，FARTCOIN/PUMP 空对冲开不出来）。
  - `可负担价格上限` 50U：小资金避开 AVGO/MSFT/MSTR/BTC 这类“一手最小合约 > 目标 1.75×”的标的（之前强开反复选 MSFT/MSTR 被 OKX 以“最小 0.01 张（约 $4–6）当前分配不足”拒绝）。
- `trend-align` 也加对冲腿（`hedgeEnabled, hedgeMax 3, RSI 68/32, hedgeConviction .42`）：多头一边倒 → 取最多 hedgeMax 个原模型空/超买标的做空对冲；空头一边倒 → 超卖做多对冲；**影子盘同样应用 trend/hedge 方向 + balance 层**（之前 shadow 完全没跑 balance，7 个全是多）。
- 实测方向：`多 31 / 空 3 / 空仓 138`（之前 32/0/140）；实盘强开 DOT long 1.79U 验证；对冲空 FLOKI 100000 也实际成交过（在旧 0.5ATR/0.8R 极紧止损下很快被扫掉；已把 trend 止损/目标恢复为 1.2 ATR/1.5R/2.2R）。
- **已把你过极端的拨盘恢复为可运行默认值**（本次 1.0.84）：
  - balance：minBal4、maxNet60、maxSide70、hedgeBoost5、hedgeSize100%、weights crypto1/us1.1/other.9、市场占比 70/70/40%；
  - trendAlign：minClassic .08、flatNonTrend on、stopAtrMult 1.2、target1R 1.5、target2R 2.2（hedgeMax3/hedgeConviction.42）；
  - sizing：minSinglePositionPct .20、minSinglePositionUsd 25、smallBookUsd 100（manual 30% 保留）；forcedEntry 默认 on/15min/minPos2/bothSides on/sideMin1/hedge30%/maxPrice50；
  - risk 仍 maxPositions13/maxHeat17.5/maxPerMarket15/maxSameSide10（未动）。

## 3. 自动训练/模拟仓启动资金可设置（实盘资金 或 自定义 U）

- `POST /d01/api/autotrain/session/start` 接受 `{capitalMode:'live'|'custom', capitalUsd, restart:true}`：
  - `live`：取 **当前实盘权益**（`loadState().equity`）作为训练资金；`custom`：按填的 U（1–1e7，非法拒绝）；
  - 双轨时 **只重置 paper shadow 训练账本/会话**（`resetPaperState(capital,'paper')` + `startSession(...,'paper')`），**live 主轨完全不动**；纸面单轨时重置 paper 主账本；live-only（parallelPaper=false）明确拒绝（不改真实账户）；
  - 记录日志/消息；返回 capitalSource/capitalUsd/trainingEquity/session；下一 tick 起训练持仓/权益按新资金。
- 训练页新增 **「训练资金（每次启动训练前可设）」**：下拉 `实盘资金 X U` / `自定义 U` + 输入框 + **「以该资金重启训练盘」**；显示当前训练资金/来源（paper shadow），提示“重启只重置训练盘，live 主轨不变”。`data-training-capital`。
- 实盘实测：训练页 17:43 的重启会话（runId 1eba…，paper shadow equity 5.85）证实了“重启训练盘按资金重置、live 不动”；当前 paper shadow training equity 5.85、1 个 DOT 影子仓、journal 31。

## 4. 当前状态（约 18:10 本地）

- 1.0.84 安装运行：PID 6960 / CDP 9343（最新一次构建安装）；**live+paper 双轨 running**。
- **实盘：DOTUSDT long 3 张 @0.5966 ≈1.79U**，DOT 价格 ≈0.5969；live equity≈5.84；`reconcile.ok=true, remote=1`；`recovery.stale=0, blocked=false`；`pendingOrders=0`；`tickError=null`；`session.opens=4/trades=5`。方向：多31/空3/空仓138。
- **paper shadow**：DOTUSDT long 1 个影子仓，equity 5.85；trainingSource=paper-shadow；trainingEquity 5.85；autotrain journal 31（双轨来源）；`classic-evolve` 候选 **8 个**（sample 22–30，等待独立验证窗口/验证通过后自动晋级），at 09:56–10:0x；scheduler 每 5min。
- 刚把 balance/trend/sizing 极端值恢复默认（见 §2），下一 tick 起按 1.2ATR/1.5R/2.2R 止损目标、多空平衡、force 阀门运行；实盘 DOT 多单保留；FLOKI 对冲空单之前被紧止损扫掉，恢复后 force 会继续按“多空都要有”加小仓对冲。
- 未激活 v3/未开自动再训练；不保证盈利；新开的强制/对冲仍可能被交易所拒绝（最小手数/保证金）或止损；`force` 只绕过软信号/均衡，不绕过硬闸门。

## 5. 测试 / 资产

- 新增 `tests/force-hedge-capital.test.mjs` **4/4**（强制超时/可负担、 一边倒短对冲翻转止损/目标、maxPositions 尊重；trendAlign 对冲腿；训练资金端点/UI/force/reconcile 接线/1.75×/fillsInferred）；`trend-align/recovery-evolve/autotrain-shadow/position-minimum` **13/13**；本轮定向 17/17；全量上一版 729/727/2（未重跑全量）；bundle 1,217,209 chars。
- 最终 1.0.84 资产：exe **116,165,486** / SHA-256 `3BAE77DE96FC627A3F168AE7939C1FCA3414D05D76385803F0B6D42206B85916`；blockmap 121,886 / `CED8D6819A3FA1D29C39BDC15636C3EC2D51105B64BDFE213FCCC3D772F10742`；latest 356 / `E1F59417ED0E6403DFF221A00B1400C704D416817177FAECC2FFFC82A678C88A`；sha512 `myhHGaIwtAlZBoDy9nbmuB6vx5wbdmjtsfelLhjzSy6hBnvFLah71Ua/Cv1HRt31erZlqcMywwVjZVymFLC6gA==`；releaseDate `2026-12-19T10:06:24.147Z`；桌面/下载 1.0.84；1.0.83 及更早保留；1.0.64 撤回。
