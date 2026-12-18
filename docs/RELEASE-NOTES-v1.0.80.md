# D-01 Cockpit v1.0.80（已被 1.0.81 取代）

> 1.0.81 增加单标的最小比例/金额下限与手数就近/向上取整，修复 0.09U 保证金碎仓。见 RELEASE-NOTES-v1.0.81.md。

# D-01 Cockpit v1.0.80 — 阶段趋势对齐：上升趋势→做多 / 下降趋势→做空（经典净分确认）；不再全都做空/空仓

2026-12-19 · Windows x64 · **1.0.80 取代 1.0.79（1.0.78/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 你反馈的问题：阶段与信号里上升/下降趋势都显示“做空”

- 核实（新鲜快照）：`model_primary` 的 12h 宏观模型原始输出确实是 **多 0 / 空 20 / 空仓 152**（有效模型 20 个全空；152 个 `no_valid_forecast`），而阶段里 `trendUp` 90 个、`trendDown` 25 个——所以阶段是上涨/下跌，方向都显示空。1.0.79 只做了“解释 + 可见”，没有改方向，**没有解决你要的“方向要跟阶段一致”**。
- 1.0.80 新增 **阶段趋势对齐层**（`quant/trend-align.js`），在 `model_primary` 方向之后、playbook/balance 之前执行，并同步修改 `instrument.signal` 与 `updates`，因此 **阶段与信号表、方向判定、实际下单方向一致**：
  - **trendUp → 做多**（需 `classicNet` 同向且 ≥ `minClassic` 默认 0.08）
  - **trendDown → 做空**（需 `classicNet` 同向且 ≤ −0.08）
  - 趋势阶段但经典净分不确认/不足 → **观望（空仓）**，**不逆势做空**
  - 非趋势阶段（shock/range/squeeze）→ 默认 **观望**（`flatNonTrend` 可关，关后保留模型方向）
  - 新开计划：止损 = ATR×`stopAtrMult`（默认 1.2）；目标1/2 = 止损距离×`target1R`(1.5)/`target2R`(2.2)；conviction 由趋势强度（ADX+经典净分）给出 **0.26–0.75**（这是趋势强度分，不是模型概率；会明确标注 `engine:"trend"` / `trendAlign`）。
  - **只影响新开；旧仓不自动反手**（例如 EIGEN 是旧空单，现阶段 shock→观望；不会自动变多，需你手动平或等止损/止盈）。
- **实测（1.0.80 新鲜快照，tickError=null，age≈17s）**：
  - 原始模型：多 0 / 空 20 / 空仓 152（有效 20，全部空）；与短线冲突 14 个（EIGEN、TAO、DOT、WLD…）。
  - **趋势对齐后实际：多 17 / 空 5 / 空仓 150**（覆盖模型 20 个）。
  - 做多 Top：FLOKI 0.690、LDO 0.681、PUMP 0.667、META 0.613、ETHFI 0.604、SUI 0.595、UNI 0.590、ONDO 0.586、ORDI 0.585、TAO 0.569、WLD 0.561、FARTCOIN 0.550、BNB 0.546、OP 0.535…（trendUp + 经典净分同向）；
  - 做空：INJ 0.592、SOL 0.558、BTC/NEAR/MSTR 等（trendDown + 经典负净分）；
  - 非趋势/未确认：EIGEN（shock）→ 观望；不再显示做空。
  - UI「阶段与信号」已实际显示 FLOKI/LDO/… **做多**、INJ/SOL **做空**、EIGEN 等观望；不再“上升/下降趋势都做空”。

## 2. 拨盘（可调控，默认开启）

量化 → 风控 & 仓位限制拨盘 → 分组 **「阶段趋势对齐（上升趋势→多 / 下降趋势→空，经典净分确认）」**：
- `阶段趋势对齐（上升→多 / 下降→空）` `trendAlign.enabled` 默认 **on**（关→回到 model_primary 原始方向）
- `趋势对齐 · 经典净分门槛` `minClassic` 默认 **0.08**（0–0.5；越低方向越多/越激进；高→更多观望）
- `非趋势阶段 · 观望` `flatNonTrend` 默认 **on**
- `趋势对齐 · 止损 ATR 倍数` `stopAtrMult` 默认 1.2；`目标1/2（R）` 默认 1.5 / 2.2
- 保存 `/controls/apply` → `config.trendAlign`，下一 tick 热生效；`/controls` 返回；`snapshot.trendAlign` 给计数/overrides；每个 `instrument.trendAlign` 给原因（如 `trendUp + 经典净分 +0.204（同向）→ 趋势对齐做多`）。
- 若你不想覆盖模型：把 `enabled=off` 即可回到 12h 模型方向（多0/空20/空仓152）；若你想“趋势冲突只过滤、不反手”，可以把 minClassic 调高让更多趋势观望（仍是空仓，不会做空上升趋势）。

## 3. 方向判定面板（更新）

- `方向判定（阶段趋势对齐 ON · control=model_primary）`：**模型原始 20/172 有效：多 0 / 空 20 / 无有效 152（空仓）；趋势对齐后实际：多 17 / 空 5 / 空仓 150（覆盖模型 20 个）**；批次 12/18 20:00 → 有效至 12/19 08:00（12h）；fastPath 80%。
- 阶段规则、Top 方向（趋势对齐项显示“多/空 · 经典净分 · ADX · regime · ret24”）、模型原始与短线冲突清单（14 个）与“其中符合阶段+经典净分的覆盖 20 个，其余观望；不再按 12h 空头逆势做空”。
- 净敞口/单边仍按 1.0.79 的“建仓期 grace”：≥4 仓才生效；当前 **1 仓 EIGEN short、净敞口 25.4%/60%、1 仓<4 不拦、crypto 1/9、未触发最大限制**（DOT 已不在持仓；EIGEN 为旧空，新方向观望）。
- 如果下一 tick 出现合格趋势多/空信号，会按趋势对齐的新开计划（ATR 止损/R 目标）与现有 balance/risk/playbook 过滤后开仓；**旧 EIGEN 空单不会自动平/反手**，要处理请手动平或等止损/止盈。

## 4. 测试 / 资产

- 新增 `tests/trend-align.test.mjs` **3/3**（trendUp 多/trendDown 空、模型覆盖、ATR 止损/1.5R/2.2R、经典净分不足→观望不做空、非趋势观望/可关、disabled 不改；engine updates/snapshot、API、6 拨盘）；`trend+limits+balance` 合跑 **12/12**；全量上一版 716/714/2（旧 symlink + Binance 418 外部）；本轮定向+实际 UI 已验；bundle 1,210,718 chars。
- **1.0.80 最终安装**：PID 43928 / CDP 9317；`tickError:null`、snapshot age≈17s、`last-snapshot.json` 刷新；live session running；当前 1 仓 EIGEN short 19；实盘权益≈5.8385；原风险拨盘 maxPositions13/maxHeat17.5/maxPerMarket15/maxSameSide10；balance（1.0.79 已恢复）minBal4/maxNet60/maxSide70/hedgeBoost5/hedgeSize100%/weights1/1.1/0.9/市场占比70-70-40；trendAlign 默认 on（minClassic .08/flatNonTrend on/stop1.2/1.5R/2.2R）；manual30%、固定名义0、profitLock on/20/50。
- **重要 bug 修复保留**：1.0.79 的 `playbook`/`balance` 外层作用域修复（此前 `playbook is not defined` 使快照不刷新）仍在；trendAlign 也改为外层 `let`（本轮一度 TDZ `Cannot access 'trendAlign' before initialization`，已修并实测 `tickError:null`）。
- exe **116,149,010** / SHA-256 `68AB86FC3D36043BF42AE8A8DAD2BFEEC8D3A6948A337230AC237869D601291E`；blockmap 121,829 / `CE13652A1B1EBD8CE2AA973BA30164363917CFAFF23C6D5586E0EB3A0C74E2FA`；latest 356 / `B26B7314B2DEACE184BEBAAD4970AA0E351A3F919F3446F0BDFF826D926911BE`；sha512 `J8mc4YUYzO8UOQTG2ddzU69UuKutR4TdabcGssWihzhPnZOTmw2o5ukCtpHeOwouYxBC6Anc8PsDKJvZYsoD3g==`；releaseDate `2026-12-18T17:23:50.397Z`；桌面/下载 1.0.80；1.0.79 及更早保留；1.0.64 撤回。
- 截图：`docs/demo/55-trend-aligned-signals.png`（阶段与信号显示做多/做空；方向判定行）。
- 限制/诚实：趋势对齐是**新策略行为**（阶段 trendUp/Down + classicNet 确认，非模型概率、未做长期统计验证）；可能开多/开空在新方向；`trendUp` 但经典净分不足→观望；旧仓不自动反手；不保证盈利；未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变。
