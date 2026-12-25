> **已被 1.0.125 取代（暂停持续进化/每日窗口保留/记忆库性能治理；124 的实盘最低门槛放开继续生效）**

# 1.0.124 — 放开实盘最低 5U / 1U 门槛：默认不设最低权益，1U 以下账户也可下单

> 用户要求：放开实盘的最少 5U 限制，让 1U 以下都可以做。

## 1. 原来卡在哪里
- `config.js` 默认 `risk.minLiveEquityUsd: 5`；且 `index.js` / `engine.js` 用 `Math.max(1, Number(... ?? 50))` 把它强制成 **至少 1U**，所以即使改小也会卡在 1U。
- 实际守卫：`/live/account`、`/session` 的 `liveGuard`（止盈止损/新开仓提示）以及引擎 `liveEquityGuard`（`blockOpenForStep = true`，暂停实盘新开仓）。
- 账户权益 <1U 时，`portfolio.js` 小账户 min-notional 分档仍是 0.25U（<20U 档），而 20% 目标只有 0.2U 或更低 → 即使没有 5U gate 也会被判 `below-min-notional` 而不开仓。

## 2. 修复（1.0.124）
- **默认值改为 0 = 不设最低权益门槛**：`CONFIG_DEFAULTS.risk.minLiveEquityUsd = 0`；`configVersion` 10 → **11**，迁移规则：旧配置里仍是旧默认 `5` 的自动改为 `0`（升级即放开）；之后若用户显式填正数（如 0.5/5），仍按可选最低门槛生效（`liveEquityGate` 支持 0.5U 级）。
- 新增 `quant/live-min.js` `liveEquityGate(equity, configured)`：
  - `min = Math.max(0, Number(configured) || 0)`（不再 `Math.max(1, ...)`）；
  - `blocked = min > 0 && equity < min`；`min=0` 时永不禁开；
  - 正数门槛时的 reason 明确提示“把 risk.minLiveEquityUsd 设为 0 可关闭该门槛”。
- `index.js`（`/live/account`、`/session` 的 liveGuard）与 `engine.js`（`liveEquityGuard` / `blockOpenForStep`）全部改用同一 `liveEquityGate`；reason 文案去掉“建议充值至 ≥$500”。
- **sub-1U 仓位规模**：`portfolio.js` min-notional 分档新增 **equity < 5U**：`minNotional = min(configuredMin, max(0.005, equity × 0.05))`；5–20U 仍 0.25U、20–100U 0.5U、100U+ 正常。
  - 实测：0.8U → minNotional 0.04U、建议目标 0.16U（20%）；0.5U → 0.025U / 0.10U；0.2U → 0.01U / 0.04U；均不再 `below-min-notional`；20U 仍 4U 不变。
- 现有风控不变：杠杆/单标的/总敞口/止损/回撤冻结/核心审计/亏损保护/对账仍生效；小账户风险预算仍按 smallBookRiskPct 等原规则。
- 注意：**交易所自身的最小合约张数/最小名义**（OKX 每个合约的 minSz/lotSz，体现在 `venue.js` 的 venue minNotional）不是本应用的门槛，无法由本应用放开；若某个标的的 1 张合约名义 > 账户能负担的规模，仍会被交易所/venue 拒绝（skip，不伪造成交）。本版本放开的是应用层的 5U/1U 最低权益门槛与 sub-1U 的 app min-notional。

## 3. 测试 / 发布
- 新增 `tests/live-min-124.test.mjs` 2 项：
  - live gate：0/未配置允许 0.8U、0.4U；旧 5U 仅显式配置才拦；可选 0.5U 正数门槛生效；旧 configVersion10+min5 迁移为 0/version11；之后显式 0.7 保留；index/engine 均用 liveEquityGate 且无 Math.max(1)/??50 残留；
  - sub-1U 仓位：0.2/0.5/0.8/0.99U 都能 sizeEntry 出正仓位且不 below-min-notional；0.8U→0.16U；20U 仍 4U。
- 全量 JS：**823 tests / 822 pass / 1 skipped / 0 fail**。

## 4. 实测（1.0.124 已安装运行）

- 升级后 `state/config.json`：`configVersion=11`、`risk.minLiveEquityUsd=0`（旧 5 已自动迁移）。
- 实机 `/live/account`：`equity=4.1509U`、`available=4.1535U`、`minLiveEquityUsd=0`、`liveGuard.blocked=false`、`reason=null`；`/session`：`liveGuard.blocked=false / minLiveEquityUsd=0`、`venue={live:true, simulated:false}`、`books={live:4.15, primary:4.37}`。
  - 即：**当前实盘权益 4.15U（低于旧 5U 门槛）已不再被应用层拦截**；可正常启动实盘/新开仓（实际成交仍由 OKX 合约最小张数/最小名义与保证金判定）。
- sub-1U 仓位已由单测验证：0.2U→0.04U、0.5U→0.10U、0.8U→0.16U、0.99U→0.20U，均不再 `below-min-notional`；20U 仍 4U 不变。
- 自动训练/模拟盘（1.0.123 同步修复）继续正常：`trainingEquity=546.61`、本轮 `+2.62U / +0.48%`。
