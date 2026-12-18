# D-01 Cockpit v1.0.76（已被 1.0.77 取代）

> 1.0.77 修复平光后旧快照多空统计造成的幽灵限制/0仓文案。见 RELEASE-NOTES-v1.0.77.md。

# D-01 Cockpit v1.0.76 — 运行控制实盘权益对齐 + 「当前限制/为何没新开/要放开调什么」人性化提示

2026-12-19 · Windows x64 · **1.0.76 取代 1.0.75（1.0.74/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 为什么还是 6 笔（核实结论）

- 不是新 run 又开了 6 笔：`snapshot.progress` 显示 `opens=0`、`positionsCount=6`、**`inherited=6`**、`runPositionsCount=0`；`session.json` 新 run 于 **00:05:17** 启动（`opens=0/trades=0/partialCloses=1`，上一轮因 -2% loss 停止）。**这 6 笔是上一轮的旧仓，本轮继承**；旧仓不会自动平/反手（继承机制）。
- 当前新开被 **3 项多空/市场均衡限制** 拦（拨盘是你当前设置值）：
  1. **净敞口上限**：净空 **82.7% > 10%**（`balance.maxNetExposurePct=10`）；同向空开被 `balance_net_exposure` 拦；反向（对冲）多不拦。
  2. **单边持仓占比上限**：空头占比 **100% > 30%**（`balance.maxSideSharePct=30`，`minBalancePositions=2` 已生效）→ 同向空开被 `balance_side_share`。
  3. **加密市场配额**：crypto **6 / 1**（`cryptoMaxSharePct=5`，`floor(13×5%)=1`）→ 同向 crypto 被 `market_quota`；对冲豁免。
- 其它上限当前未触发：最大持仓 **6/13**（余量 7）、组合热度 **12.19% / 17.5%**、单市场 6/15、同向 6/10、maxSideShare 生效中。`hedgeBoostPct=0`、`hedgeSizeMultPct=30`、`cryptoWeight/usWeight/otherWeight=0.1` → 即使有多头信号，对冲加分 0、仓位×0.3、排序分被压到 0.1×；**当前也没有有效多头信号**（BTC/AAPL conviction=0），均衡层不会凭空空开多。
- 要放开同向空（三选一/组合）：
  - 提高 `balance.maxNetExposurePct` **10 → ≥83**（当前净空 82.7%），同时 `maxSideSharePct` **30 → ≥100**，`cryptoMaxSharePct` **5 → ≥54**（让 crypto 配额 ≥7）；或
  - 手动平/减部分空仓，使净敞口<10%、空头占比<30%、crypto≤1；或
  - 等合格多头信号做对冲（对冲不拦净敞口/单边占比/市场配额），并把 `hedgeBoostPct` 调回 5、`hedgeSizeMultPct` 100、`usWeight` 1.1、`cryptoWeight` 1。
- 若要**立刻多空适当**：现在只能手动平/减部分空（没有任何多头信号可自动加对冲，不能伪造信号）；下一 tick 有合格多头时，会按对冲规则优先/加分/放行。

## 2. 运行控制资金不一致 — 已修

- 现象：RunCard 用 `snapshot.reconcile.equity`（旧快照 5.86/5.94 等）或 paper `stats.equity`，而实盘账户卡用 `/live/account`（5.930）；且 `progress.changePct` 基于纸面权益；看起来“运行控制资金 ≠ 实盘”。
- 1.0.76：RunCard 在 live 时**每 10s 拉 `/live/account`**，`equity` / `openPositions` 用交易所实时值（不可得时才退 reconcile/stats）；`runPnl/runPct`、`changePct`、达标/止损进度条按 live equity + 本轮 baseline（5.86）重算；标题旁标 **“本轮权益（交易所权益 · 与实盘账户一致）”**；实测 RunCard 与实盘账户卡均显示 **5.93**（same source），不再出现 5.86/5.93/5.94 三个数并存。
- `positionsValue` 显示 `6 · 继承 6`；新 `LimitStatusPanel` 显示“本轮新开 0 · 继承上一轮 6”。本轮基准 5.86（session.baselineEquity）；交易所权益 5.93 → 本轮约 +0.07（+1.2%）；不再拿旧 reconcile 当权益。

## 3. 新增「当前限制 / 为什么没新开 / 要放开调什么」面板

- 全宽卡片（量化→运行台，RunCard 下方；`data-limits`），每 12s 刷新；显示：
  - **限额一览**：最大持仓 当前/上限 · 组合热度 当前/上限 · 净敞口 当前/上限 · 单边占比 多/空 当前/上限（及生效仓数）· 市场 crypto/us/other 当前/上限 · 同向最大 · 单市场最大 · 固定名义 · 权重 · 对冲加分/仓位；
  - **当前同向新开被 N 项限制拦住**；每项：`当前 X，上限 Y` + **`要放开：...`** + `对应拨盘：key（建议 ≥value）` + “改完下一 tick 生效；已有仓不会自动平/重算”；
  - **为什么还是 6 笔**：本轮新开 0/继承 6；同向被拦；反向对冲不拦净敞口/单边占比/市场配额，但需合格反向信号；最多还可开 7 笔对冲；当前无多头信号；当前对冲拨盘（hedgeBoost=0、hedgeSize=30%、weights=0.1）会让对冲很弱，建议值；
  - 覆盖 `maxPositions`、`maxHeatPct`、`balance_net_exposure`、`balance_side_share`、`market_quota_crypto/us/other`、`maxSameSide`、`maxPerMarket` 的提示与建议值；无拦截至时显示“未触发最大限制（是否开还要看信号/其它闸门）”。
- 实测当前输出：`当前同向新开被 3 项限制拦住`；建议 `balance.maxNetExposurePct ≥83`、`balance.maxSideSharePct ≥100`、`balance.cryptoMaxSharePct ≥54`；`为什么还是 6 笔：本轮新开 0、继承上一轮 6…最多还可开 7 笔对冲…`；截图 `docs/demo/51-limit-notice-live-equity.png`。
- 测试：新增 `tests/limits-notice.test.mjs` **2/2**（RunCard live 用 `/live/account` 且与实盘一致、继承/opens 显示；LimitStatusPanel 限额/拦因/要放开/拨盘名/建议值/为什么 6 笔/对冲说明）；全量 **716 tests / 714 pass / 2 fail**（唯一既有 Windows symlink `inspectBundle`；`fullmarket-paper-data` 因 Binance fapi 418 IP banned 外部限流）；bundle 1,203,155 chars。

## 4. 当前真实状态（00:17 本地）

- 安装运行 1.0.76：PID 11192、CDP 9299；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary。
- 新 run（00:05:17 启动）**running**；`opens=0/trades=0/partialCloses=1`、**继承 6 仓**（DOT1 / ETHFI1 / FARTCOIN3 / ICP0.2 / EIGEN24 / FLOKI100000）；实盘权益 **5.930**、可用 5.604；旧快照 5.86/5.94 差异已解释；`/live/account` 与 RunCard 均 5.93。
- 当前拨盘（你设）：`maxPositions=13`、`maxHeatPct=17.5`、`maxPerMarket=15`、`maxSameSide=10`、`minBalancePositions=2`、`maxSideSharePct=30`、`maxNetExposurePct=10`、`hedgeBoostPct=0`、`hedgeSizeMultPct=30`、三个市场权重=0.1、三个市场占比=5%、`manualNotionalUsd=0`、`positionMode=manual/0.30`、profitLock on/20/50。**这些是你当前设置，我没有改回**。
- 组合热度 12.19% < 17.5；最大持仓 6/13；crypto 6/1；净空 82.7%/10%；空占比 100%/30% → 新空被拦；无多头信号 → 没新开；所以仍 6 笔。
- 未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变；不保证盈利。

## 5. 资产 / 测试

- exe **116,140,038** / SHA-256 `1BD2FCE231DA3A55FA015CAEE8C22C7502BF219EEFB38640E8DE53C0724AB1AB`；blockmap 121,921 / `78F21B18B505F95F0859DFB80CF70C1DC7E7D9D84649C85E8B1A88A17AA9FAC4`；latest 356 / `C31AFF29CE1E0EF13F0572D0036E416685BB06490585351FEC4801612B744406`；sha512 `39jYuyvus7Oy2XqgNe4zIWN4Hk1dlBaFEap+yqj1iegsZOu9DF3/lPnmhcI2TaPD2UJl3cFyiiBNyl0mzOpu/A==`；releaseDate `2026-12-18T16:17:44.642Z`；桌面/下载 1.0.76；1.0.75 及更早保留；1.0.64 撤回。
- 全量 716/714/2；`limits-notice` 2/2；bundle 1,203,155；截图 51。
- 限制：新 run 继承旧仓不会自动处理；对冲需真实反向信号；当前权重/对冲拨盘很弱（你设的 0.1/0/30%）导致即使有多头信号对冲也偏弱；建议按面板调；不保证盈利。
