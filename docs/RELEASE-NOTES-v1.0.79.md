# D-01 Cockpit v1.0.79（已被 1.0.80 取代）

> 1.0.80 新增阶段趋势对齐（trendUp→多/trendDown→空），解决上升/下降趋势都显示做空。见 RELEASE-NOTES-v1.0.80.md。

# D-01 Cockpit v1.0.79 — 修复 tick 快照因 `playbook is not defined` 不刷新；净敞口改为“建仓期不拦、按实际仓位”；拨盘恢复合理值；新增“方向判定”解释

2026-12-19 · Windows x64 · **1.0.79 取代 1.0.78（1.0.77/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 发现并修复的严重 bug：快照自 1.0.74 起不再刷新（`playbook is not defined`）

- 现象：切到 1.0.74 后，量化页信号/方向/多空/限额一直是旧的（旧快照 22:49:57；长达 2h+），但实盘账户/持仓/权益在变（例如 EIGEN 19 仓、权益 5.87）；所以你看“趋势涨但判定全是空/空仓”时，**看到的是一份旧快照的方向**；同时限制面板把旧快照数据与实时持仓混在一起。
- 根因：1.0.74 把 `const playbook = evaluatePlaybook(...)` 写在 `if (tick && live && instruments.length) { ... }` 的**条件块内**，而 `lastSnapshot = { ..., playbook, balance }` 在块外组装。每次 tick 在 `paper.step` 之后执行到快照对象时抛 **`ReferenceError: playbook is not defined`**；结果：委托/paper/session 已更新（所以会开仓、有 events），但 `lastSnapshot` 从未赋值 → `/snapshot` 一直返回旧快照；`tickError` 之前没暴露，所以表面看只是“方向不动/面板数据对不上”。
- 修复（1.0.79）：
  - 在快照外层作用域声明 `let playbook = null; let balance = null;`，条件块内改为赋值 `playbook = ...; balance = ...;`；快照对象正常组装并写入 `last-snapshot.json`。
  - `/health` 增加 **`tickError`** 字段，便于以后立刻发现 tick 异常（不再无声失败）。
  - 实测：`tickError: null`；`/snapshot` 时间戳 **age 约 40s**（不再是 2h+）；`last-snapshot.json` 正常刷新；当前方向/模型概率/趋势/限额都来自实时 tick。

## 2. 净敞口/单边占比不再“把 1 仓的小账户卡死”（建仓期 grace + 合理拨盘）

- **在哪里设置**：量化 → **风控 & 仓位限制拨盘** → 分组 **「多空均衡 / 对冲 & 市场权重（加密 vs 美股）& 固定名义」**：
  - `净敞口上限（净多/净空）` → `balance.maxNetExposurePct`（你之前是 **10%**）；
  - `单边持仓占比上限` → `balance.maxSideSharePct`（30%）；`均衡生效最少持仓数` → `minBalancePositions`（2）；`加密/美股/其它·最大持仓占比`（5/5/5%）；`对冲信心/仓位`（0 / 30%）；权重（0.1/0.1/0.1）。
- **怎么算**：
  - `多名义 = Σ(多仓 qty×mark)`；`空名义 = Σ(空仓 qty×mark)`；`净敞口% = (多名义 − 空名义) / 权益 ×100%`（限额看绝对值；正=净多、负=净空）；
  - `单边占比% = 同方向持仓数 / 总持仓数 ×100%`；`市场配额 = floor(maxPositions × 该市场最大持仓占比%)`；`对冲=反向候选`。
  - 你之前 1 仓 EIGEN 19 × ~0.076 ≈ 1.44U / 权益 5.85 ≈ **24.7%**；10% 上限在单仓 30% 手动仓位下**从第一仓起就必然超**，于是 1 仓也被判“净空 24.7%>10%”拦死——这是设置过极端 + 限制没有“建仓期”概念。
- 修复：
  - **建仓期 grace**：`净敞口上限` 与 `单边占比上限` 只在 **持仓数 ≥ `minBalancePositions`** 后生效；不足时允许先建仓（`evaluateBalance` 与 `paper.step` 同 tick 动态都改）。市场配额仍按各自上限、对冲豁免；`maxPositions` 独立。
  - **我已把你过极端的多空拨盘恢复为推荐值**（仅这些；其余 maxPositions13/maxHeat17.5/maxPerMarket15/maxSameSide10/manual30%/manualNotional0 未动）：`minBalancePositions=4`、`maxNetExposurePct=60`、`maxSideSharePct=70`、`hedgeBoostPct=5`、`hedgeSizeMultPct=100`、权重 crypto1 / us1.1 / other0.9、市场占比 crypto70% / us70% / other40%。可在上述分组随时改回。
  - 实测当前：**持仓 2（EIGEN + DOT，DOT 是恢复后新开的）**、净敞口 **45.1% / 60%**、单边占比 **100%（2 仓 <4，建仓期不拦）**、crypto **2/9**、组合热度 4.59%/17.5% → **`未触发最大限制`**；不再出现“1 仓就被净敞口 24.7%>10% 拦死”。（4 仓后 net/单边才恢复约束；同向最多约 4 仓 → 想继续同向需调高净敞口/单边或先对冲/平仓，面板会提示。）
  - 注意：这些是**风控/均衡**上限，不是“开仓按钮”。0 仓或未触发限制时仍可能因模型无信号/未达门槛/冷却/热度等不开；不要把所有 0 笔都归因到净敞口。

## 3. 为什么“全是空/空仓”：不是余额/均衡改的方向，而是 12h 宏观模型 + 覆盖

- 新鲜快照实测（1.0.79，01:11）：**模型有效 20/172；多 0 / 空 20 / 空仓 152（其中无有效预测 152）**。
- **空仓 152 个**：`yuanxi.valid=false`、`reason:"no_valid_forecast"`（模型无有效预测）→ `model_primary` 只能 flat；不是被多空/净敞口/单边改成空仓。
- **有效 20 个全空**：`up≈32.7% / down≈67.3%`（EIGEN 67.26%↓ / 32.74%↑）；预测批次 **12/18 20:00 → 有效至 12/19 08:00（12h 窗口）**，不是实时翻转。**control=model_primary** 下方向由 `yuanxi`（`ys-macro-fullmarket-20261218-102343`，12h 宏观）给出；`playbook/balance` 只做拦截/信心/仓位/止损宽度，**不会把空改成多**。
- 因此你看到“趋势上涨却判空”：**短线 regime/ret24 涨 ≠ 12h 宏观模型看多**；当前 EIGEN 12h 模型空 67.3%，但短线 ret24 +7.5%、RSI≈69.6；有效信号里 **16 个是“短线涨/模型空”冲突**（EIGEN、TAO、DOT、WLD、SUI、STX、PUMP、FLOKI…）。这是 12h 窗口与短周期趋势的差异，不是方向算错；想按短线趋势/经典信号，请把 **control 从 `model_primary` 切到 `blend` / `classic`**（或等 12h 预测刷新到 08:00 后）；无多头模型输出就不会开多，不能靠均衡层凭空造多。
- 新增 **「方向判定」** 可见行（`data-direction`，限额面板内）：实时显示模型有效数/多空/空仓数量与 `no_valid_forecast` 数、预测批次与有效期、Top 有效方向及 up/down 概率、短线 regime/ret24、冲突标的列表、以及“为什么全是空/空仓”的解释。
- 测试：`balance-allocation` 新增「1 仓 30% 手动仓 net 25% 不被 10%/30% 拦；4 仓后才拦」；`limits-notice` 新增方向判定断言；`balance/limits/progress` 合跑 **10/10**；全量上一版 716/714/2（旧 symlink + Binance 418 外部），本轮为定向 10/10 + 实际 UI 验证；bundle 1,207,646 chars。

## 4. 当前状态（01:11 本地）

- 安装运行 1.0.79：PID 26588 / CDP 9313；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary；session running。
- 实盘 **2 仓**：EIGENUSDT short 19、DOTUSDT short（新开）；实盘权益 ≈ **5.85**；本轮 baseline 5.87；`tickError null`；快照 age≈40s；`/snapshot` 方向：多0/空20/空仓152（有效模型 20）。
- 拨盘：risk maxPositions13/maxHeat17.5/maxPerMarket15/maxSameSide10；balance 已恢复推荐（enabled、minBal4、maxNet60、maxSide70、hedgeBoost5、hedgeSize100%、weights 1/1.1/0.9、市场占比 70/70/40%）；sizing manual/0.30/manualNotional0；profitLock on/20/50。
- 截图：`docs/demo/54-direction-and-limits-fixed.png`（方向判定 + 未触发限制 + 限额一览）。
- 限制/诚实：12h 模型 20:00 批次的空头判断到 08:00 前不会翻转；16 个短线涨/模型空冲突仍在；我们**没有自行改变 control 模式或模型**；如需趋势跟随，需你决定切 blend/classic。不保证盈利；未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变。

## 5. 资产

exe **116,143,989** / SHA-256 `E2071B8942669D476FD3F5FAAF2F2A62BF8D3A7B86E4A85CD8876C533CF8AD87`；blockmap 121,899 / `EEBF4BFED668C7FD909956DC3A5D4869E87A5FD20342C135129B604727F0F2B7`；latest 356 / `B83112F5C1AF20E3F69D754DB995E9D0B98211AB9748FA4D7E597BA0C89B9409`；sha512 `MXXUOioRxeh3vtn9kV5GSIdB9btJ4dE/rU0k0F0QxnLrCJwqHszCNQRI/zEkEilypU2GClFlDFGgex+5d/TuuA==`；releaseDate `2026-12-18T17:10:48.528Z`；桌面/下载 1.0.79；1.0.78 及更早保留；1.0.64 撤回。截图 54。
