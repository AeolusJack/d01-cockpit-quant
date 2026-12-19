# D-01 Cockpit v1.0.81（已被 1.0.82 取代）

> 1.0.82：历史未确认订单自动归档解除阻断、live+paper 真实双轨、经典策略自动验证/晋级进化。见 RELEASE-NOTES-v1.0.82.md。

# D-01 Cockpit v1.0.81 — 单标的仓位最小比例（固定下限）+ 小资金比例优先/大资金金额下限 + 新开按手数就近/向上取整（不再 0.09U 保证金碎仓）

2026-12-19 · Windows x64 · **1.0.81 取代 1.0.80（1.0.79/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 为什么手动 30% 却只开出 0.09U 保证金（COIN 0.01 张）

- 实盘记录（1.0.80，01:27–01:28）：
  - **COINUSDT long**：计划 qty **0.01898332**（≈1.75U，30%×权益 5.84U → 约 1.75U）；OKX 合约规格 `ctVal=0.01, lotSz=1 张` → `contractsFor()` 用 **floorTo**（向下取整）→ 只发 **1 张=0.01 COIN≈0.92U**，保证金≈**0.09U**（16% 权益），目标 30% 被向下切掉近一半；
  - **SOLUSDT short**：计划 qty 0.02617839 → lot 0.01 → floor→0.02 张≈1.14U（19.6%），也是被向下取整。
- 所以“0.09”是 **COIN 的保证金**（0.01×92.07/10x≈0.093U），不是仓位比例数字；根因是**交易所手数取整只向下** + 没有“单标的仓位最小比例/最低名义”硬下限；手动 30% 被“hedge 30% / weekend / 手数 step”多重削减到碎仓。
- 现有 COIN 0.01 张是 1.0.81 之前开的**旧仓**，不会自动加仓/重开（已有仓不重算）；新规则只作用于新开。

## 2. 1.0.81 修复

### A. 新增“单标的仓位最小比例（固定死）”及资金分层
- `sizing.minSinglePositionPct` 默认 **0.20（20% 权益）**：**% 模式（auto/手动）目标名义不得低于 权益×此比例**；即使 hedge/周末/时段乘数把目标压低，或手动%设得更低，也会被抬回这个下限。
- **小资金（权益 < `smallBookUsd`，默认 100U）比例优先**：不套用大资金固定美元下限；6U/几十 U 就按 20%/30% 比例，不再被 25U/50U 的“大账户门槛”卡住（小资金就是调试/积累）。
- **大资金（权益 ≥ 100U）结合数值**：
  - 固定名义模式（`manualNotionalUsd>0`）→ 目标 = max(固定 U×乘数, `minSinglePositionUsd` 默认 **25U**)；小资金账户不受这个 USD 下限限制（50U 账户填 5U 仍是 5U）。
  - % 模式大资金仍按比例（如手动 30% × 权益），**不再强制 20% 比例地板**（20% 地板只用于小资金，避免大账户被比例+流动性/上限互相打架）；大资金的最低绝对值由 `minSinglePositionUsd` 控制。
  - 大资金/固定单笔仍可用 `manualNotionalUsd` 直接给 50/500/5000/50000U。
- **低于最小目标 90% 的碎仓直接跳过**（`below-min-position-target` / `liquidity-below-min-position`），不会开半个目标的小单；小资金 auto 的 riskHardCap 不再压过最小比例（会抬到至少 minTarget），否则 6U 账户 1% risk 永远到不了 20% 而下不了单；大资金 auto 仍受 riskHardCap 约束。

### B. 新开按手数“就近取整，少填 >10% 就向上取一手”，而非一律 floor
`venue-okx.js` 新增 `roundContractLots`（导出纯函数）；`contractsFor` 支持 `round:'nearest'`：
- **开仓**（非 reduceOnly）：
  - 取 **nearest** 整手；若 nearest 比目标少 **>10%**（或小于 minSz）→ 取 **ceil** 上一手；
  - 若向上取整后名义 **超过目标 1.75×** → **跳过**（`null`，不下单；如 1.75U 目标碰 BTC 4.5U/张，不会放大成 2.6×）；不会为了凑整过度放大；
  - **COIN**：目标 1.75U → 1.898 张 → nearest 2 张 → **0.02 COIN≈1.85U，保证金≈0.18U**（不再 0.093U）；**SOL**：目标 1.75U → 0.03078 → nearest 3 张（0.03）≈1.72U（不再 0.02=1.14U）；目标 20% 且 COIN 1 张只有目标的 79% → 向上取 2 张≈1.85U（≤1.75×）。
- **平仓/减仓**（reduceOnly）仍 **floor**，绝不超过持仓；不会因取整多平。
- 实际成交仍受 OKX 实际 lot/可用保证金/滑点/部分成交影响；面板底部旧提示“目标 0.9U 可能落成 0.56U”已更新为新规则说明。

### C. 拨盘（在「多空均衡 / 对冲 & 市场权重 & 固定名义」组）
- `单标的仓位最小比例（固定死）` `sizing.minSinglePositionPct` 默认 **20%**（5–50%，步长1%）；
- `小资金阈值（低于=比例优先）` `smallBookUsd` 默认 **100U**（20–1000）；
- `大资金/固定名义 · 单标的最小名义` `minSinglePositionUsd` 默认 **25U**（0–1000）；
- 原有 `固定单笔名义（0=按百分比）` `manualNotionalUsd`、手动%/自动%、`maxSymbolPct`、`maxGrossPct`、`minNotional`、流动性参与等继续生效；保存 `/controls/apply` 下一 tick 热生效。
- 例：权益 5.84U、手动 30%：目标 1.75U；COIN→2 张≈1.85U（保证金≈0.18U）；SOL→3 张≈1.72U；权益 1000U、固定 5U → 目标 25U；权益 50U、固定 5U → 5U；权益 100000U、固定 50000U → 50000U（受 symbol/gross/流动性上限约束）。

## 3. 测试 / 实测

- 新增 `tests/position-minimum.test.mjs` **4/4**（小资金比例地板：manual 30%×exposure .3 → 抬回 20%=1.17U；COIN 1.75U 目标→≥1.75U·90%，margin≈0.18U 不再 0.09；大资金固定 5U→25U、50U→50U、5000U→5000U、50000U→50000U；小资金固定 5U 仍 5U；大资金%模式不强制20%地板；lot 取整 COIN 2 张/SOL 3 张/平仓 floor/BTC 一手过大→跳过；接线）；`position-sizing-policy` 更新为新最小比例行为；`risk-controls` 更新为小资金 min-ratio 优先、大资金 riskHardCap 仍生效；`balance/limits/playbook/trend` 更新后均过。
- 实盘旧仓（COIN 0.01、EIGEN 19）不重算；**1.0.81 后新开**将使用新规则。当前 1.0.81 实测：**tickError:null**，sizing `mode=manual, pct=0.30, minSinglePositionPct=0.20, smallBookUsd=100, minSinglePositionUsd=25`；live 2 仓（COIN 0.01 old≈0.93U/保证金0.09、EIGEN 19≈1.47U/保证金0.15）；权益≈5.8465；balance 仍为你当前值（maxSide30/maxNet10/minBal2/weights .1/hedge0/hedge30/caps5）→ 新开仍可能被均衡拦住（这是另一组拨盘；要开新仓需按限额面板把净敞口/单边/市场配额/权重/对冲调回合理值或关闭 balance）。
- 背景：1.0.79/1.0.80 的 `playbook/balance` 外层作用域修复、trendAlign 外层 let 修复（快照刷新、tickError）保留。
- 全量：**726 tests / 724 pass / 2 fail**（唯一既有 Windows symlink `inspectBundle`；`fullmarket-paper-data` 因 Binance fapi 418 IP banned 外部限流）；targeted 29/29（position-minimum/position-sizing/risk-controls/balance/playbook/trend/limits）；bundle 1,212,049 chars。
- 资产（最终 1.0.81，含 small-book riskHardCap 修复）：exe **116,151,462** / `7C6F54B9FCA3103437D322AFCD3B1C080B76E979BB74E0E861C62C9F09F54F54`；blockmap 121,853 / `253606DA6C07211BEB62180EE2BDC818F7E86B97C76176E3C3FD3D924EA6AB3C`；latest 356 / `8268BBE3D7A8EA640D23228BA8D6A285EDBB2DD2EAE998810806689D2EEC1EED`；sha512 `t4Izt6Ai4EyfnY2Z0pxH1KtKE0gNBFL/oNhBY0rXywsBktD/sz4g7CORaNs57rHh0N+oklJ2ZmLy+11SueEKog==`；releaseDate `2026-12-18T17:45:13.465Z`；PID 43392 / CDP 9321；桌面/下载 1.0.81；1.0.80 及更早保留；1.0.64 撤回。
- 诚实边界：最小比例/最大手数取整只保证“目标不被手数向下切成碎仓/不被乘数压到低于下限”；交易所实际成交可能因最小手数、可用保证金、滑点、部分成交不同；一手超过目标 1.75× 会跳过（可能该标的在你的资金下根本开不了）；不保证盈利；未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变。
