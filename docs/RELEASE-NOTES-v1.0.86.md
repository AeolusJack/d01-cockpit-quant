# D-01 Cockpit v1.0.86（已被 1.0.87 取代）

> 1.0.87 修复元始训练室上线与7天模拟 emb_profile 形状不匹配 + 7天loop启动链。见 RELEASE-NOTES-v1.0.87.md。

# D-01 Cockpit v1.0.86 — 修复 paper 影子盘停摆导致 dual.paper 与训练持仓不同步（trendAlign 未定义 / 主轨写入 live 持仓 / paperSession const 抛错 / 重置不清旧持仓）+ dual.paper 中文标签 + 训练持仓/成交列严格对齐

2026-12-19 · Windows x64 · **1.0.86 取代 1.0.85（1.0.84/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 根因：双轨 paper 影子盘 1.0.84 起每 tick 抛错、已停摆；训练持仓其实是 live 持仓

- `runPaperShadowTick` 里 1.0.84 新增的 shadow 方向覆盖/对冲用了 **buildSnapshot 局部变量 `trendAlign`**，在 shadow 函数作用域不存在：
  - 每 tick 抛 `trendAlign is not defined`（`execution-paper.json` 里 10:14–10:26 连续 `session paper-shadow-error error trendAlign is not defined`）；
  - shadow 在 `paper.saveState` 之前就 throw → **paper-parallel.json 冻结在 10:24:54 重置后的 500U / 0 仓**；session-paper opens/trades 也停在 0；而运行台 dual.paper 读的正是它 → 永远 0；
  - 即使 shadow 偶尔跑通，`recordAutotrain` 的主轨调用仍用 **live 的 current.equity / current.positions** 覆盖训练 → 自动训练「训练持仓」显示的是 live 的 DOT/COIN/GOOGL/TAO（4 笔）；所以“dual.paper 全 0、训练持仓却有仓”看起来像不同步，实际训练持仓是实盘仓。
- 另一个隐藏错误：shadow block 里 `const paperSession = getSession('paper')` 随后 `paperSession = setPartial(...)` → **`Assignment to constant variable`**，开仓后抛错并跳过 shadow 的 `recordAutotrain` / 计数同步。
- 还有：`applyCapitalReset` 没清 `openPositions` → 重置资金后旧训练持仓残留；训练亏损/回撤基准被 live 5.84 vs 500 误算成 98.83% → `riskScale 0.4 / defensive`。

**1.0.86 修复**：
- shadow 内用 `trendAlignByKey = new Map(instruments.filter(i=>i.trendAlign).map(i=>[i.key,i.trendAlign]))`，不再引用未定义 `trendAlign`；shadow 覆盖/balance/hedge 全部正常。
- 训练数据来源严格 paper shadow：
  - 主轨 `recordAutotrain` 在双轨时改用 `paper.loadState('paper')` 的 equity/trades/openPositions（只把 live 平仓记 journal，source=live；训练持仓永不写 live 仓）；
  - shadow 记录用 `shadow.trades`，`openPositions: shadow.positions ?? []`（兜底空数组，绝不回退 live）；shadow 返回 `trades: current.trades`；
  - `let paperSession` 修复 const 重赋；session-paper opens/trades/positions 与 ledger 同步；
  - `applyCapitalReset` 清 `openPositions`（新训练回合从空持仓开始）；重置时 riskScale=1/status=running；旧 journal 保留（journalOffset）。
- **实测（1.0.86 最终版，10:36 资金重设 500U 后）**：
  - paper shadow：`paper-parallel.json` equity **499.4006**、**7 仓**：AMD/AMZN/AVGO/BNB long + GOOGL/SPY/TAO short（**多 4 / 空 3，多空都有**）；`session-paper` opens **7**、trades **0**；`trades` 0；
  - snapshot `sessions.paper`：equity **499.4**、opens **7**、trades **0**、positions **7**、source shadow；
  - autotrain：`status running`、`riskScale 1`、`startEquity 500`、`peak 500`、**openPositions 7 笔 = 与 paper-parallel 完全同 key/同方向**（AMD/AMZN/AVGO/BNB 多，GOOGL/SPY/TAO 空）；`journal 32 / journalOffset 32`；progress `profitPct 0 / pnl 0 / trades 0`；
  - live 仍 4 仓（8 开/6 平）未受影响；`last-snapshot` 新鲜；`execution-paper` 最新只有 `trade open`，不再有 `paper-shadow-error`；`tickError undefined`。
  - 运行台 dual.paper 卡片实测文本：`模拟盘（paper 影子）｜运行中｜影子｜paper-parallel｜权益 499.40｜本轮盈亏 -0.60 (-0.12%)｜已平仓 0｜已开仓 7｜持仓 7｜账本 paper-parallel · a757be82…`；live 卡 `权益 5.84 / 已平仓 6 / 已开仓 8 / 持仓 4` —— **已开仓/已平仓/持仓与 session-paper 完全一致**。

## 2. dual.paper 中文标签

- i18n 补 `dual.live` / `dual.paper`：
  - 中文：`实盘主轨（live）` / `模拟盘（paper 影子）`；英文：`Live primary` / `Paper shadow`。
  - 之前直接显示原始 key `dual.paper` / `dual.live`，已消失；其余指标（权益/本轮盈亏/已运行/已平仓/已开仓/持仓/账本）原有中文正常。

## 3. 自动训练：训练持仓/训练成交列没有对齐

- 根因：表头与数据行虽用同一套 grid 列宽，但**表头标签全部左对齐**，数据列是右对齐（价格/数量/止损/止盈/现价/盈亏）→ 视觉上明显错列；固定 px 宽度在窄窗口还会溢出。
- 修复：
  - 抽出共享模板：`posCols = 'minmax(96px,1.25fr) 40px 82px 78px 86px 86px 82px 104px minmax(120px,1.3fr)'`，表头与每一行**用同一模板**；`posAligns` 与数据单元格完全一致（标的左/方向中/数值右/时间左）；
  - journal 表同样：`journalCols = '86px minmax(96px,1.1fr) 40px 82px 82px 74px 86px minmax(100px,1fr)'` + journalAligns（开仓价/平仓价/数量/净盈亏右对齐，方向居中）；
  - 每行/表头 `whiteSpace: nowrap`、`boxSizing: border-box`、`minWidth 920/880`，外层 `overflowX: auto`，窄窗口整表一起横向滚动；
  - 数据属性：`data-training-positions` / `data-training-positions-header` / `data-training-position-row`、`data-training-journal` / `-header` / `-row`。
- 实测 DOM：训练持仓表头 9 列与第一行 9 个单元格的 `left` **逐列 diff=0**，对齐属性完全一致（left/center/right 对应）；7 行持仓；训练成交 20 行；截图 `docs/demo/58-training-columns-synced.png`。

## 4. 当前状态（约 18:40 本地）

- 1.0.86：PID 46160 / CDP 9349；live+paper 双轨 running。
- paper shadow：499.4U、7 仓（4 多 3 空）、opens7/trades0；训练资金 500U（自定义，刚重设以清理旧 defensive 状态）；trainingSource paper-shadow；autotrain openPositions 7 笔与 paper 完全同步；progress 0%；journal 32 保留 offset32；classic-evolve 候选 8 个。
- live：5.84U、4 仓（TAO 空 / GOOGL 空 / COIN 多 / DOT 多），已开仓 8、已平仓 6；reconcile ok、recovery blocked false、pending 0、tickError null。
- 运行台：paper/live 并排区块（含看详情）+ 实盘操作；自动训练：训练资金/训练持仓/训练成交/经典进化，不再混 live 账户/信号/执行流水。
- force 阀门 on/15min/minPos2/sideMin1/hedge30%/maxPrice50；trend 1.2ATR/1.5R/2.2R；balance minBal4/maxNet60/maxSide70/hedge5/weights1-1.1-.9/市场占比70-70-40；sizing manual30%/minPct20%/minUsd25/smallBook100；risk maxPositions13/maxHeat17.5。

## 5. 测试 / 资产

- 新增 `tests/shadow-sync-columns.test.mjs` **3/3**（shadow 内不得引用未定义 trendAlign；trendAlignByKey；shadow.trades；主轨 dual 读 paper 账本；shadow openPositions 兜底 `[]`；`let paperSession`；capital reset 清 openPositions；dual 中文标签+dual.js 读 session opens/trades/positions；列模板/对齐/横向滚动/数据属性）；本轮跑 `shadow-sync-columns + autotrain-shadow + autotrain-progress-ia + recovery-evolve` **12/12**；之前 force-hedge-capital 4/4；全量上一版 729/727/2（本轮未重跑全量）。
- 最终 1.0.86 资产：exe **116,167,827** / SHA-256 `71213A15C928B90A580DBDA81CE7AA2E2A446F2802B3EB1D166B6485286BC7D9`；blockmap 121,963 / `B8D48B36A34BDE777EC60E2EC6620CBD81CEB32B6C22464D8C9638E545375668`；latest 356 / `9C1E32F6C17AF0F26457E19CF053FF3BD996691A005392181A1399B22114C9F4`；sha512 `8g2rgnRry+tZymzCynRclyWQxAiXpjsoP5/FVnV1MQrztiKnINOkJi5iDCDKgCqfkS2CYUS7z+Ra6UzZg2+owg==`；releaseDate `2026-12-19T10:32:20.666Z`；桌面/下载 1.0.86；1.0.85 及更早保留；1.0.64 撤回。
