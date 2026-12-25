# 单标的仓位 / 资金-流动性-胜率拨盘（1.0.69）

> 目标：单标的仓位不再小到“尘埃”（1.0.66 时 paper 出现 0.01–0.02U 名义），但也不盲目放大；按**实际权益、24h 流动性、完整交易胜率/样本**给出推荐，自动范围 **5%–30% 权益/标的**，手动拨盘 **5%–40%**；大资金碰到低流动性标的自动降档，低于 5% 权益下限则**跳过该标的**（避免滑点），而不是硬买。
> 代码：`quant/portfolio.js`（`recommendedPositionPct` / `sizeEntry` 新参数）、`quant/sizing-policy.js`（拉 `universe.json` 的 `volume24hUsd` + 按已完整平仓交易聚胜率）、`quant/paper.js` 传参、`engine.js`（每 tick 注入资金/流动性/胜率，风控减仓保留下限）、`index.js` `/plan/apply`、UI「仓位拨盘」。
> 配置：`sizing.positionMode`（`auto` 默认 / `manual`）、`sizing.singlePositionPct`、`minPositionPct` 0.05、`maxPositionPct` 0.30、`maxVolumeParticipationPct` 0.0005。**只作用于下一笔新开仓**；已有持仓不重开/不加仓；风控触发/冻结/止损止盈逻辑不变。

## 1. 自动推荐（auto）

- **资金档基数**：权益 `<20U → 15%`；`20–100U → 12%`；`100–1k → 10%`；`1k–10k → 8%`；`≥10k → 6%`。
  * 理由：小资金若按“1% 风险 / 20% 止损”只得 5% 权益，再被风控减仓就成尘埃；小账户给 15% 左右才有意义；大资金单标的占比小一些、分散更好。
- **流动性档乘数**（`volume24hUsd`）：`≥50M ×1`；`≥10M ×0.9`；`≥3M ×0.75`；`≥1M ×0.6`；`<1M ×0.4`。
- **交易积累/成功率乘数**（只统计**完整平仓**的来回，排除 `risk-derisk` / `risk-lock` 部分减仓；来自当前 paper 的 `trades`）：
  * `n≥8`：胜率 `≥55% ×1.15`、`≥50% ×1.05`、`≥45% ×0.9`、`≥35% ×0.75`、`<35% ×0.6`；
  * `n=1–2`：`×0.85`（样本太少先保守）；`n=0` 或 3–7：`×1`（中性）。
- 计算：`pct = clamp(base × 流动性乘数 × 胜率乘数, 5%, 30%)`；`targetNotional = 权益 × pct`。
- **极端止损风险硬上限**：`notional ≤ 权益 × effectiveRisk × 2 × entry ÷ stopDistance`。`effectiveRisk` 小账户（<20U）5%、20–100U 2%、其余 1%；所以 stop 很宽时不会把推荐仓位打到 3 倍风险预算；一般 20% 止损不触发。
- **流动性硬上限**：`liquidityCapUsd = volume24hUsd × 0.05%`（`maxVolumeParticipationPct=0.0005`，可配 0.01%–2%）。`targetNotional = min(targetNotional, liquidityCapUsd)`；若 `liquidityCapUsd < 权益 × minPositionPct(5%)` → **返回 `liquidity-too-low`，不开仓**（例如 10 万 U 账户、24h 成交额 300 万 U 的小币：上限 1500U < 5% 权益 5000U → 跳过）。资金越大，越不会去做流动性不足的标的。
- 之后仍走既有上限：单标的保证金占用 ≤ 权益×`maxSymbolPct`（当前 20%，×10x 杠杆 → 名义 ≤200% 权益）、总敞口 ≤ `maxGrossPct` 150%、总权益杠杆 ≤ `maxLeverage` 1.5×；开仓前 `minNotional` 门槛（小账户按 0.25/0.5U 缩放，中等账户 min(25,5%权益)，避免 25U 门槛吃掉 100–500U 账户的计划仓位）。
- **当前 6U 账户例子**（无完整平仓样本、流动性档 ×1）：推荐 `15%` → **0.90U 名义**（10x 保证金 ≈0.09U，20% 止损约 0.18U ≈3% 权益）；不会到 0.01–0.02U。自动实际 `targetNotional` 0.90U；极端止损才被硬上限压低。

## 2. 手动拨盘（manual）

- UI：量化 → 账户与盈亏 → **「仓位拨盘 · 单标的占权益」**：`自动推荐 / 手动拨盘` + 滑杆 **5%–40%** + 保存（`POST /d01/api/plan/apply {positionMode, singlePositionPct}`）。
- 手动时 `targetNotional = 权益 × 拨盘%`，仍受流动性硬上限、单标的/总敞口/风险硬上限与 minNotional 约束；手动 **40%** 约为 6U 账户的 2.4U 名义（10x 保证金 0.24U；20% 止损最大约亏 0.48U≈8% 权益），是上限，不建议常态满拨。
- 推荐区间 10%–18%（小资金取 15% 左右）；自动范围 5%–30%，手动放宽到 40%；「不要太小、不要太大」的折中；想保守可手动 5%–10%，想更积极 20%–30%，40% 是上限。
- 保存后写 `config.sizing.positionMode/singlePositionPct`；**下一笔新开仓生效**；已有持仓、风控减仓、止损止盈、冻结逻辑不重开/不改。保存成功后提示；`/d01/api/plan` 可查当前配置。

## 3. 风控部分减仓不再把仓位削成尘埃

- 旧行为：`risk-derisk` 每次 `portion=0.5`，20 分钟冷却；重启用冷却重置（1.0.67 已修）但旧仓位已被减到 0.01–0.02U。
- 1.0.69：`risk-derisk` / `risk-lock` 前检查“本次减仓后的剩余名义”是否低于 `max(0.1U, 权益×minPositionPct=5%)`；低于则**跳过这次部分减仓**并记 `risk action=skipped` 事件（不改变触发/冻结/止损/止盈）。1.0.69 实测 6 个纸面持仓（0.01–0.02U）不再被继续削；`partialCloses` 从 31→36 后稳定（36 是 1.0.68 安装前最后几次减仓累计），不再增长。新开仓按新政策通常 0.9U，首次 50% 减仓后约 0.45U（7.5% 权益），再减到 0.225U 会低于 0.30U 下限 → 跳过；不会到尘埃。
- `trades` 仍只计完整平仓来回；`partialCloses` 独立计数（1.0.67 口径）。风控冻结、新开仓拦截不变。

## 4. 当前真实状态（1.0.69，保持 1.0.68 的交易态）

- **未改当前模型/周期/交易模式**：paper、liveEnabled=false、fullmarket v2 `ys-macro-fullmarket-20261218-102343`、timeframe 12h、control=model_primary、172 标的；loop 6420/33888；instruments 172、dataNotes 0；真实 OKX 5.98U 空仓。
- 当前 6 个 paper 空单（SUI/DOT/ETHFI/FARTCOIN/ICP/INJ）仍是 1.0.68 时的很小残余（0.01–0.02U），**没有重开/加仓**（保持目前）；`trades=0 / opens=6 / positions=6 / partialCloses=36` 稳定；`paper` 仍被风控冻结新开（`risk_frozen`）；新仓位政策在下一笔允许的新开仓生效。
- 配置已保存：`sizing.positionMode='auto'`、`singlePositionPct=0.15`；`maxSymbolPct=0.2`、`maxGrossPct=1.5`、`minNotional=25` 未变；`riskPerTrade` 仍 0.01（小账户有效风险按 5% 内部缩放）；`/d01/api/plan` 可核对。
- 说明：真实账户 5.98U 时 OKX 永续最小名义可能高于 0.9U（部分标的 5U+）；paper 是研究/验证，**真实 live 小账户仍可能因交易所最小下单量无法按此开仓**；不保证盈利；v3 无 edge/65% 未达不变。

## 5. 测试

- 新增 `tests/position-sizing-policy.test.mjs` 5/5：6U 自动 15%=0.9U（不是尘埃）；手动 15%=0.9U/40%=2.4U；10 万 U 遇 300 万 U 成交额标的 `liquidity-too-low` 跳过；巨大资金被 0.05% 成交额 cap；胜率/样本乘数；risk partial 不计胜率；极端输入拒绝；universe 流动性读取。
- D-01 全量 **693 tests / 692 pass / 1 fail**（唯一既有 Windows symlink EPERM；一次并行运行中 integration old-macro 时序失败，单跑 28/28 与全量重跑均通过，属并发时序 flake，非本改动引起）；bundle up to date（1,151,740 chars）。
- 构建/发布：1.0.69；截图 `docs/demo/44-sizing-dial.png`；`RELEASE-NOTES-v1.0.69.md`。
