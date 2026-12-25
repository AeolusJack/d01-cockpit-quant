> **已被 1.0.102 取代（423 只读白名单 + live loop profile 范围修复）**

# D-01 Cockpit v1.0.101 — 止损/止盈/减仓平仓被最小手数拒单的根因修复（浮点数量 floor 成 0 张）

2026-12-19 · Windows x64 · **1.0.101 取代 1.0.100**。本版是紧急实盘修复：**止损/止盈/风险减仓的 reduce-only 平仓单因数量浮点误差被 OKX 最小手数校验拒单**，导致价格跌破止损后仓位仍在；修复后实盘 NVDL/MSTU 的止损单立即成交。另修了"当前 1h bar 开始于开仓之前"时用整根 bar 高低点误触发止损/止盈的隐患，并附上模拟盘/实盘差异的实测核对。

## 1. 现象与根因（不是止损没触发，是平仓单被拒）

- 实盘 `paper.json` 里 NVDL 多单 qty=`0.09999999999999998`、MSTU 多单 qty=`0.09999999999999996`；止损已到（NVDL 低 11.538 ≤ 止损 11.610；MSTU 低 4.983 ≤ 止损 5.048），引擎也确实每轮在发 `stop` reduce-only 单。
- `venue-okx.js roundContractLots` 对 reduce-only 用 `floorTo(raw, lotSz)`：NVDL 合约 `ctVal=1, lotSz=0.1, minSz=0.1`，`0.09999999999999998 / 0.1 = 0.9999999999999998` → `Math.floor(...) = 0` → `lots < minSz` → 返回 null → 报 `OKX 最小 0.1 张（约 0.1000 NVDL），当前分配不足`。不是交易所拒，是本地浮点数量校验把它当成 0 张。
- 累计被拒（`orders.json`，修复前）：**stop — NVDL 119 次、MSTU 51 次、MSTR 29 次；risk-derisk — BTW 166 次、INIT 8 次；entry — SPY 6 次、QQQ 3 次、META 2 次、O 1 次**；共 388 张 rejected 单。止损单每轮重发、每轮被拒，所以"到了止损却没平仓"。
- **止盈走完全相同的 `marketOrder({reduceOnly:true}) → roundContractLots({round:'floor'})` 路径**，对任何 0.1 / 0.01 张的最小手数仓位都会同样被拒（NVDL/MSTU/MSTR 的止盈价此前尚未触及，所以没表现为止盈拒单；单元测试覆盖同一路径）。
- 风险减仓 50% 的 BTW 只有 1 张最低手数，0.5 张 floor 成 0 张 → 166 次 risk-derisk 被拒，负向风险时的减仓也没生效。

## 2. 修复

- `venue-okx.js floorTo`：加 `+1e-9` epsilon，只吸收浮点尘埃（`0.09999999999999998/0.1`→1 张），真实不足一手仍 floor 为 0。
- `roundContractLots`：base qty 先 `toFixed(8)` 归一；reduce-only 增加 `minLotClose`：
  - 浮点尘埃/全仓平仓：按预期整手 floor（NVDL 0.1、MSTR 0.01）；
  - 低于最小手数的部分减仓：**向上取到最小可执行手数**（BTW 0.5→1 张），宁可把 1 张的极小仓位整体减掉，也不再无限重试被拒的 0.5 张；entry 路径**不变**，仍严格拒绝 `minLot > 1.75×target` 的过大首单（SPY/QQQ/META 这类高价股不会偷偷放大）。
- `paper.js` 止损/止盈判断：若 `update.barStart < position.openedAt`（当前 1h bar 在开仓前就开始了），**不再使用整根 bar 的 high/low**，只用当前 mark（mark 穿过止损/止盈仍触发）；bar 在开仓后开始才使用 bar 极值。`engine.js` 两个 updates 构造处补 `open`/`barStart`。避免开仓瞬间被"开仓前已经到过的价格"误止损/误止盈；回测（无 barStart）行为不变。
- 回归测试：`tests/position-minimum.test.mjs` 新增浮点 0.1/0.01 全仓、0.5→1 减仓、entry 仍拒绝 SPY 过大首单断言；`tests/paper.test.mjs` 新增开仓前 bar 不触发、开仓后 bar 触发、mark 穿止损仍触发断言。`position-minimum + paper` 13/13 通过。

## 3. 修复上线后的实盘验证

- 1.0.101 安装（18:07Z 左右），随后 live tick：
  - **18:09:15Z NVDLUSDT stop filled qty 0.1**（成交价 11.54，pnl −0.01 U）；
  - **18:09:17Z MSTUUSDT stop filled qty 0.1**（成交价 4.984，pnl −0.01 U）；
  - **18:09:19Z BTWUSDT risk-derisk filled qty 1**（0.5 张部分减仓按新逻辑向上取 1 张，把这张最小手数仓位整体减掉，pnl +0.03 U）——修复前这项被拒 166 次；
  - 随后 **BTW 新开 1 张**（18:09:42 filled）与 **INIT 新开 10 张**（18:09:40 filled）；STRN 已在 18:04 reconcile 平仓（−0.03 U）。
  - 18:10Z 状态：持仓 6（MSTR/PLTR/COIN/SPY/INIT/BTW），equity **5.179**；trades 87；两笔止损与 BTW 减仓 status=`filled`，不再 rejected；`orders.json` 最新不再出现 0.0999999 拒单。
- 当前仍持：MSTR（止损 61.4586，价 61.7+ 未到）、PLTR、COIN、SPY、INIT、BTW；目标价均未到。任何 0.1/0.01 仓位的止盈将按 0.1/0.01 张正常提交；risk-derisk 的 1 张减仓已验证。
- 说明：止损/止盈仍是**本地引擎按 1h lastBar 极值/当前 mark 检查后发 reduce-only 市价单**（不是交易所原生条件单）；这次修好后本地检查触发的单能真正成交。若 app 挂掉/断网，本地止损仍不会保护仓位——这是另一层架构风险，不在本次改动内，后述。

## 4. 模拟盘为何盈利很多、实盘却亏：实测核对（2026-12-19 18:08–18:10Z 快照，修复前后）

**结论：数据和信号同源，但不是同一本账、不是同一套执行约束；"盈利标的都是实盘开不了的高价股"只对了一部分，不是全部。**

| | 训练影子盘 paper-parallel | 实盘 paper/live |
|---|---|---|
| 起始/当前权益 | 500 → **538.53 U（+7.7%）**；峰值 551.02 | 5.85 → **5.15 U（−12.0%）**；trades 86（18:09Z）；18:10Z 5.179 U / 87 笔 |
| 成交 | 142 笔；86 胜 56 负；realized +63.63 U | 84–86 笔；48 笔 pnl=0；非零 3 胜 33 负；realized −0.47 U |
| 持仓/名义 | 11 笔；名义 2670.8 U = **495.9% 权益** | 5 笔（修复后）；名义 ~26 U ≈ **~500% 权益** |
| 盈利来源（按标的） | AAVE **+48.95**、APT +16.90、ALLO +15.58、INIT +13.78、O +7.27、ALGO +4.96（前六全是加密 alt） | 多为 0.00~−0.05 的小额；最大亏损 AKE −0.05；止损被拒期间亏损未封顶 |
| 早期高价美股 | AMD/AMZN/AVGO/AAPL 各 150–368 U 名义，**仍是持仓**，当前未实现约 −0.11/−0.04/−0.05/−0.77 U（不是已实现利润） | 无法按相同比例复刻；见下 |

**机制（代码层）**
1. **同源**：同一份 `last-snapshot` 的行情/信号、同一 ONE/ensemble 方向、同一 `paper.step` 的止损/止盈/移动止损/锁盈/费用公式；同一 `config`。
2. **不同账本**：`paper-parallel` 是 500 U、创建于 10:35Z 的独立训练影子账本；`paper.json` 是 5.85 U 的实盘会话账本。各自按自己的 equity/positions 算 `sizing`、`riskPerTrade`、`gross cap`、`maxPositions`；买卖/持仓/成交完全不同，不是"模拟盘赚的钱会同步到实盘"。
3. **实盘多了 OKX 最小手数/可用保证金/拒单/对账闸门**；影子盘在 mark 上直接按任意数量成交，**不模拟 OKX 最小手数、拒单、部分成交、真实滑点，也不等待 live 的 reconcile**。live 在 18:00:02 的决策明确是 `blocked 对账待确认`；18:01:20 live 开 COIN+SPY 后总名义 27 U/5.2 U=518% → `portfolio.block=true`；18:01:30 影子盘仍能开 AAVE/ALGO。影子盘甚至没有 live 的 playbook/session 追高/时段保护，规则并不完全相同。
4. **资金体量差异（你的直觉）确实存在，但作用方式不是"高置信优先队列"**：
   - 影子盘 500 U 时单标的名义 68–898 U（约 13%–167% 权益）；实盘 5.85 U 按同比例只有约 1–10 U 目标。OKX 最小手数：AMD 0.01 张=5.12 U、AMZN 2.67 U、AVGO 3.90 U、AAPL 3.41 U、SPY 7.29 U、QQQ/META 类似；`maxOvershoot=1.75` 使"最小手数 > 1.75×目标"的高价标的首单被拒（SPY 6 次、QQQ 3 次、META 2 次拒单），AMD/AAPL 连单都没尝试。影子盘 500 U 时这些最小手数占比极小，所以能开 AMD/AMZN/AVGO/AAPL。
   - **但影子盘已实现利润前六全是加密 alt（AAVE/APT/ALLO/ALGO/INIT），不是高价美股**；live 对这些标的 AAVE/APT/ALLO/ALGO 的订单数是 **0**（不是最小手数拒单，而是当时 live 已被 500% 名义上限/reconcile/既有仓位卡住，或未轮到它）；O 的最小 1 张=10 U 被拒；INIT 实盘有 16 笔成交+8 笔被拒。高价美股 AMD/AMZN/AVGO/AAPL 在影子盘里**尚未止盈**，当前是持仓、未实现很小，不能算作"实盘没开到的已实现盈利标的"。
   - 代码里没有按 confidence 排序的"最高优先级先开"队列；`paper.step` 按 updates（市场遍历）顺序开仓，受各自账本的空位/名义/保证金/最小手数约束。live 与影子盘从 10:35 起就因**资金量→最小手数可行性→首单不同→占用上限不同→后续可选标的完全不同**，路径依赖越走越远。
5. **本次 bug 的叠加**：live 的 NVDL/MSTU/MSTR 止损被拒（119/51/29 次）、BTW 减仓被拒（166 次），使实盘亏损没有被止损封住；修复后 NVDL/MSTU 已经分别以 −0.01 U 平仓。影子盘不存在这些 OKX 拒单，所以它的回撤/止损统计更"理想"。

**所以**：
- "数据/信号互通" → 是（同一 snapshot/模型/ensemble/退出公式）。
- "资金体量导致实盘开不了某些高优先级/高确认标的" → **部分正确**：高价美股/大最小手数标的首单确实可能超出 5.85 U 账本的 1.75× 目标而被跳过；但影子盘利润主要来自加密 alt，且 live 没做 AAVE/APT/ALLO/ALGO 主要是名义上限+对账/路径差异，不是这些标的的最小手数开不了；也没有"高置信优先"的排序机制。
- 影子盘 500 U 的收益额不能直接当实盘预期：即使按比例，影子 +7.7% vs live −12.0% 的差距也来自不同标的/不同最小手数/拒单/对账/真实成交与本次止损 bug；影子盘要当"实盘预期"需先模拟 OKX 最小手数、500% 名义上限、拒单/对账与真实成交，且固定 500 U 的利润额不是 5 U 的利润额（绝对额差约 85×）。这属于后续研究，不应把当前 paper-parallel 当作实盘收益证明。

## 5. 资产 / 测试 / 状态

- 全量 JS：**756 tests / 755 pass / 1 skipped（Windows 无 symlink 权限）/ 0 fail**（`C:\deepseek-harness\demo\full-tests12.out.txt`）；新增 1.0.101 回归用例；Python 未改。
- 资产：exe **116,285,678** / SHA-256 `3C6C10CD66DC2E964CA2F3D3CC4D91697813B6B0D0FA9D4E896F08FC376F8F5C`；blockmap 122,070 / `F65534AF2F7320262C3D8AAF855AC460DA7EB0077C44F72BDA7019BA8DE40095`；latest `EFF561020DAAC3E675160E165CF63355955F44A68BA5EFFB79F3DC5950C6BEC3`；sha512 `9/V4SQ7aCmIBiBk9RxFjHLpNrNN/BkkH88SNu7eaCDeA41TAXju/jDIRK1QyL7PlWkCit+yjvuOsUdK5ABDPWg==`；releaseDate `2026-12-19T18:07:03.997Z`；桌面/下载 1.0.101。
- 当前：app PID 48244 / CDP 9376；ONE active 已推进到 r21（17:34Z，未受本次执行修复影响）；live 持仓 6（NVDL/MSTU 已止损平仓；BTW 减仓后重新开仓；INIT 新开）；classic champion 已于 16:34Z 自动回滚（训练账本回撤 7.24% ≥ 6%，rolled_back 记录保留，pin 生效），当前 no champion，config 回父代 1.35/2.1；ONE active 已由自动训练推进到 r21（17:34Z）；consistency ok / health ok。
- 未做/风险：交易所原生条件单/服务端止损（本地引擎挂掉时不会保护）；影子盘模拟 OKX 最小手数/拒单/对账；训练只用 live-feasible 影子成交。以上明确不冒充完成。

**后续状态（18:12Z 核对）：** classic champion 已于 16:34:49Z 被自动回滚（训练账本回撤 7.24% ≥ 6%，82 笔/4.3h；`cand_b382…` 保留为 `rolled_back`，不是再次被挤出；pin 生效），当前 `no_champion`，config 回到父代 tuning 1.35/2.1；consistency `ok:true`（classic ok/no champion）。ONE 自动训练持续推进到 **r21 `ys-macro-one-r21-20261219-173400`**（17:34Z，与本次执行修复解耦），active=deploy=r21，live forecasts 70=35多+35空；health ok / tickError null；worker 已安装 runtime。
