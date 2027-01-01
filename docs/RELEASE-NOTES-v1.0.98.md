> **已被 1.0.99 取代（1.0.99 加入 Platt 校准、探索重启、反单边门控与偏置监控；1.0.98 的 valid/covered 修复保留）**

# D-01 Cockpit v1.0.98 — 修复「有效预测全是做空、做多全是失效/低置信」：校准口径下 valid 与 highConf 不一致

2026-12-19 · Windows x64 · **1.0.98 取代 1.0.97（1.0.96 及更早保留；1.0.64 撤回）**。本版只做一件事：修掉 1.0.97 的 `valid` 语义 bug，并解释为什么现象不是模型"突然只会做空"。

## 1. 现象与直接原因

用户观察：元始「当前预测」里，状态为“有效”的行全是做空；做多要么“失效”，要么“低置信”。

实际 live 数据（1.0.97，172 行，r5）：

| 字段 | 数量 |
|---|---:|
| `valid:true`（UI 的“有效”） | **61**：35 条 highConf 做空 + 26 条 raw 有效但被校准成中间/低置信的 flat 做空 |
| `valid:false` | 111：其中 35 条是**校准后的高置信做多**、51 条低置信做多、25 条低置信做空 |
| `highConf:true` | **70**：35 做多 + 35 做空 |
| `covered:true`（有原始预测） | 172 |

即：**校准后“有效”与“高置信”不一致**——35 条高置信做多全部 `valid:false`，所以 UI 显示失效/低置信；61 条 valid 全是空头方向。

**根因是 1.0.97 的 `valid` 语义修复与校准口径打架：**
1. 原始 r5 模型的绝对概率有强做空偏置（训练样本/近期行情下跌居多）：raw highConf 几乎全是 short（当前 raw `prep.signals` = 61，全做空；4 个 profile 的 raw highConf 早先统计是 0 多/252 空）。
2. 展示层用**横截面相对校准**：按概率分位前 20% 做多、后 20% 做空、中间低置信。于是“高置信做多”只能来自 raw 概率较高的行，而这些行在 raw 绝对阈值下多数是**低置信**（raw `valid:false`）。
3. 1.0.97 为避免“172 覆盖被测成 valid:false”，把校准代码里的 `row.valid = cal.high` 删掉，改成保留 raw valid。结果：
   - 校准后 35 条高置信做多保留 raw 的 `valid:false` → UI `forecastState` 走 `valid===false` → 过期/失效；51 条低置信做多 → 低置信；
   - 校准后 35 条高置信做空来源 raw 有效 → `valid:true`；26 条 raw 有效但落到校准中间 → 变低置信 flat 做空但仍 `valid:true`；
   - UI 的“有效 N / 共 172”按 `valid===true` 计数 = 61，全部空头 → 用户看到的现象。
4. 这不是新模型只做空；raw 模型本来就偏空，校准把相对多头选出来后，1.0.97 的 valid 语义把它们标成了失效。

## 2. 修复

`packages/d01-quant/quant/yuanxi/macro.js`：

- **校准视图下 `valid = cal.high`**（与 `highConf` 一致）：高置信相对做多/做空都有效，中间低置信都无效；
- 新增独立 **`covered:true`** 表示“有原始预测/被覆盖”（172 行全 true；无预测行为 false）；
- 保留 raw 审计字段（`rawDirection/rawProb/rawConfidence/rawNetPred/rawProbUp/rawProbDown`）与 `predDirection/lowConfDirection`；
- `macro.validSignals` 从 `signals.size`（raw 61）改为视图内有效行数（70），与 `forecasts[].valid` 和 UI 的“有效 70 / 共 172”一致；
- `forecastState` 不变：`valid:true && reason:null` → 有效；`reason:low_confidence` → 低置信；不再出现“高置信做多显示失效”；
- **不改变执行**：engine 仍消费 raw `prep.signals` × 经典/趋势/风控，`macroStatusView` 的校准只影响展示/状态（1.0.96 的决定：执行口径保持 raw，未把相对校准多头接进下单）。所以修复后表里会出现 35 条“有效做多”，但它们是**相对校准的展示/状态口径**，不是 raw 模型的绝对做多信号，也不自动变成实盘多头；raw 执行腿当前仍是 61 条全空。执行/展示是否统一仍是待 r4/r5 到期 outcomes 证据后再决定的事，不在本修复里偷切。

## 3. 实测（1.0.98 已安装，live r5）

`/d01/api/yuanxi/status`（172 行）：

- `valid:true` **70** = 35 做多 + 35 做空；`valid:false` 102；
- `highConf:true` **70** = 35 做多 + 35 做空；`lowConfidence:true` 102；
- `covered:true` **172**；
- `macro.validSignals` **70**；
- 35 条 `highConf && direction==='long'` 全部 `valid:true`（NVDA/XAU 等；来源 `macro_live_calibrated`，rawConfidence 可低至 0.00019，raw 字段保留）；
- UI「当前预测」摘要现为 **有效 70 / 共 172 · 版本 ys-macro-one-r5-20261219-125337 · 阈值 0.033**；表里出现「NVDA 做多 … 有效」，同时中间行（BTC/ETH/SNDK 等做多）仍如实标「低置信 · 不交易」；做空高置信仍为有效。
- 截图：`docs/demo/68-forecast-valid-70-long-short.png`。

## 4. 测试

- `tests/yuanxi-macro-fullmarket.test.mjs`：改为验证校准视图语义（172 行全 `covered:true`；有效 70 = 35 多 + 35 空；highConf 70；`validSignals` 70），不再把旧“172 全 valid”当正确；
- `macro-calibration` / `macro-forecast-ui-values` / `fullmarket-paper-data` 与 `yuanxi-macro-fullmarket` 共 19 项通过；
- 全量：**750 tests / 749 pass / 1 skipped（Windows 无 symlink 权限）/ 0 fail**（`C:\deepseek-harness\demo\full-tests8.out.txt`）；无新增失败。
- 新增语义：`valid` = 当前视图可交易/有效；`highConf` = 高置信；`covered` = 有原始预测。三者关系：`valid === highConf`（校准视图）；`covered` 独立用于覆盖统计。

## 5. 需要同时说清的边界

- **这是显示/状态语义 bug，不是把模型改成看多。** raw 模型短偏置仍在：执行腿仍 raw highConf（全空）；35 条有效做多是相对分位 top20%，不是绝对概率看多；是否把校准多头接入执行，必须按 1.0.96 的预注册条件等 r4/r5 到期 outcomes 再评估，不能因为展示修好了就顺手切执行。
- 本次未改模型权重、未改训练、未改 gate、未改回滚/一致性/运行时清单；1.0.98 的 9 个 runtime 脚本与 1.0.97 相同（仅 app 插件代码 `macro.js` 变化）。
- 1.0.97 的“172 全 valid”断言是旧语义；修复没有回退 1.0.97 其他改动（split/gate/robustness/test suite 都保留）。

## 6. 资产

- exe **116,275,608** / SHA-256 `5C1E09CB783B31C40D7A2DE2728FC7C879E55614EEB668284BFC37A7EBCD9E28`
- blockmap 121,999 / `411DC9B183B4BA8882BC9D692566F9BBF0C50D4C895C17DF6F8B0FB512CA9144`
- latest `81DFC48B4A2F8C133DD2CA8BCDB842DDB7C9FAA0774CC8828DCB4706F93C41AD`；sha512 `GdJmhPY7il9liuRK6sO/zsy/INl2J0HZfAHAGh+Cmxkk5Bdl2GErwh/WHEWAFVqCsoujMYFjDI2OHDcbjnOsrA==`；releaseDate `2026-12-19T13:52:08.830Z`；桌面/下载 1.0.98；1.0.97/1.0.96 保留。
- 论文补记 1.0.98 已加入；截图 `docs/demo/68-forecast-valid-70-long-short.png`。
