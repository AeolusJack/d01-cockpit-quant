# D-01 Cockpit v1.0.85（已被 1.0.86 取代）

> 1.0.86 修复 paper 影子盘停摆导致 dual.paper/训练持仓不同步、dual 标签、训练持仓列对齐。见 RELEASE-NOTES-v1.0.86.md。

# D-01 Cockpit v1.0.85 — 修复自定义训练资金后盈利进度暴涨（重置训练基准/保留学习样本）+ 运行台/自动训练页签职责拆分（运行台只留 paper/live 并排区块 + 看详情跳转自动训练）

2026-12-19 · Windows x64 · **1.0.85 取代 1.0.84（1.0.83/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 自定义训练资金后“盈利进度暴涨”根因 & 修复

- 根因：`autotrain/session/start` 重设了 paper shadow 的训练资金（如 100U / 1000U），但 **autotrain 的 `startEquity`/`peakEquity`/`startedAt` 还是旧训练的 5.85U / 旧时间** → `progressOf` 用「新权益 100 − 旧基准 5.85」= **+1600%** 盈利进度；`trades`/`realizedPnl` 还把旧 journal 全算进本轮；`days` 也沿用旧开始时间。看起来“一下暴涨”，实际是基准没重置。
- 1.0.85 修复（`autotrain.js`）：
  - 新增 `applyCapitalReset(state, capital, {now, source, liveEquity})`（纯函数，可测）+ `resetAutotrainCapital(...)`：
    - `startEquity = capital`、`peakEquity = capital`、`startedAt = now`、`riskScale = 1`、`lastAdjustAt = null`、`status='running'`；
    - `journalOffset = journal.length`：**旧 journal 全部保留（经典策略自动进化/学习数据继续用）**，但本轮 progress 的 `trades` / `realizedPnl` / `bySource` 只用 `journal.slice(journalOffset)`；
    - 记录 `capitalSource/capitalUsd/liveEquityAtReset` 与 `capital_reset` 历史；消息通知“新训练基准、盈利进度/回撤从 0 重新计算，旧学习样本保留”。
  - `/autotrain/session/start` 在重置 paper shadow / paper 训练账本并 startSession 成功后调用 `resetAutotrainCapital(capital,{source: mode, liveEquity})`（双轨与纸面单轨两条路径）；`/autotrain/status` 的 progress 用 paper shadow equity + 新基准；`journalTotal` 仍显示总样本量。
  - 实测（1.0.85）：
    - 自定义 **100U** → `{capitalUsd:100, capitalSource:'custom', trainingEquity:100}`；`progress:{profitPct:0, pnl:0, trades:0, equity:100, startEquity:100, days:0}`；`journal:32, journalOffset:32`（旧 32 笔学习样本保留）；**不再出现 +1600%**。
    - 再切回 **实盘资金**（当前 live equity 5.84U）→ `trainingEquity:5.84`；`progress:{profitPct:0, pnl:0, trades:0, equity:5.84, startEquity:5.84, days:0}`；`journal` 仍 32 / offset 32；**live 持仓完全未动**（TAO/GOOGL 空、COIN/DOT 多仍在，见 §3）。

## 2. 运行台 / 自动训练 页签职责拆分（不再混杂重复）

- 运行台（Desk）：
  - **paper 相关只保留「模拟盘 + 实盘（双轨）」并排区块**（`DualSessionsCard`：paper shadow 卡 + live 卡、权益/盈亏/持仓/运行状态等摘要）；区块标题右侧新增 **「看详情 → 自动训练」**（`data-open-training`）→ 点击直接切到自动训练页看影子持仓/训练成交/资金/进化。
  - 实盘操作仍集中在运行台：运行控制/当前限制/大脑/实盘账户与持仓/阶段与信号/执行流水/风控&时段&force拨盘等（否则实盘无法操作）；但不再混入训练持仓、训练成交、训练资金等训练详情。
- 自动训练（Training）：
  - **只放训练盘专属**：`AutotrainCard`、**训练资金（实盘资金/自定义 U + 以该资金重启训练盘）**、`训练持仓`（paper shadow 影子持仓，实时价/浮盈亏/止损/止盈）、`训练成交明细`、**经典策略自动进化状态**（候选数/最近运行/note）、返回运行台按钮（`data-back-to-desk`）；
  - **移除**从运行台复制来的 `AccountCard`（实盘账户卡）、`TacticalPanel`（盘面与策略判定）、`ExecutionTable`（训练执行流水）、`livePositions/liveFor` live 标记覆盖；
  - 明确提示：`自动训练 = paper 训练盘专属：训练资金 / 影子持仓（与运行台并排区块同一批仓）/ 训练成交 / 经典策略自动进化；实盘主轨与实盘账户在运行台`。
- 实测 DOM（1.0.85）：
  - 运行台：`hasDual=true`、`hasOpenTraining=true`、按钮文本 `看详情 → 自动训练`；并排区块含 paper 影子卡（权益/盈亏/已运行/持仓/账本）与 live 卡。
  - 点「看详情」→ 自动训练：`trainingTab=true`、`hasBack=true`、`hasShadowSummary=true`、`hasTrainingPositions=true`、`hasLiveAccountCard=false`、`hasTactical=false`、`hasExecution=false`；训练资金栏显示 `实盘资金 5.84U / 自定义 U / 以该资金重启训练盘`；返回运行台后 `hasDual=true`。
  - 截图：`docs/demo/57-training-capital-ia.png`。
- 底层仍互通：同一批 signals/loop；paper shadow 平仓事件同时写 autotrain.journal（学习）；`classic-evolve` 自动验证/晋级同时服务两轨（当前候选 8 个，等待独立验证窗口）；训练资金重设不清 journal，只重置本轮进度基准。

## 3. 当前状态（约 18:35 本地）

- 1.0.85：PID 47576 / CDP 9345；live+paper 双轨 running。
- **实盘 4 仓，已多空都有**：`TAOUSDT short 0.01`、`GOOGLUSDT short 0.01`、`COINUSDT long 0.02`、`DOTUSDT long 3`（DOT≈1.79U）；live equity≈5.83；`tickError:null`；此前的 DOT/FARTCOIN 取整/结算/对账/自动平仓 bug 修复后，实盘能持续开仓/对向对冲；不再“只多/只空或无限等待”。
- paper shadow：刚按「实盘资金 5.84U」重启训练盘 → 训练资金 5.84U、影子持仓 0（下一 tick 按信号重建）；trainingSource=paper-shadow；autotrain progress 0；journal 32 保留（offset 32）；classic-evolve 候选 8 个；调度每 5min。
- 运行台 signal 方向仍多/空都有（上一快照 31 多/3 空/138 空仓；强开+对冲腿按“多空都要有”工作）；force 阀门默认 on/15min/minPos2/sideMin1/hedge30%/maxPrice50；trend 1.2ATR/1.5R/2.2R；balance minBal4/maxNet60/maxSide70/hedge5/weights1-1.1-.9/市场占比70-70-40；sizing manual30%/minPct20%/minUsd25/smallBook100；risk maxPositions13/maxHeat17.5。
- 注意：训练盘刚被资金重置清空影子仓是预期（“启动前设置资金”=新训练账本），旧 journal 学习样本保留；live 不受影响。

## 4. 测试 / 资产

- 新增 `tests/autotrain-progress-ia.test.mjs` **3/3**（资金重置后 profit=0/days=0/trades=0、旧 journal 保留 offset、再交易只计本轮；IA：Training 无 AccountCard/TacticalPanel/ExecutionTable/livePositions、有 back/evolution；Dual 有 data-open-training + Desk 传参；capital endpoint 调 resetAutotrainCapital 两路径）；`autotrain-shadow` 3/3、`force-hedge-capital` 4/4，合计 **10/10**；全量上一版 729/727/2（本轮未重跑全量）。
- 最终 1.0.85 资产：exe **116,166,953** / SHA-256 `F87E99E22844EA34F569FDF9E997268BFB590D1812BDA235DFD17D3CB7EBDC67`；blockmap 121,884 / `037A7293DB6D5A4BCC34D4B2EA8091543B04F9471DB3A6679AC9CD43752C6E7E`；latest 356 / `DBF19EA0D338CBA5EA670BCC504D35329FD945BF169B5BEDA3069CCBCAF939A7`；sha512 `+ljtrvHo2g6Sp/Mqr54WdUE6SPZW/i0IBAr3ioMnVxn6Zz4uRorzKiEYpzhvgEgWeytOJhLu6wX+pZ+BxWGDQA==`；releaseDate `2026-12-19T10:19:37.756Z`；桌面/下载 1.0.85；1.0.84 及更早保留；1.0.64 撤回。
