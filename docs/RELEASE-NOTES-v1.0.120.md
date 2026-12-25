> **已被 1.0.121 取代（世界剧本自动结算/历史预测/事件冲击 + 风险规避经验；120 的时间长河/说明继续生效）**

# 1.0.120 — 时间长河数据修正（训练盘成交补录、过滤委托意图、净盈亏、连续日期与“无采集”）+ 经验候选/成长度说明

> 用户反馈：时间长河点详情全是“未平”；12-24 是 0 笔、没有 12-25 今天；盈亏不对；成长度“归纳者”经验候选全为 0、规律与验证里的经验全被证伪、点 Meta Brain 审查后出现 3 条候选——是不是要加说明？

## 1. 排查结论（都是真实问题，已修）

### A. 时间长河
1. **12-24 训练盘的开/平仓从来没进 memory_events**：`captureTrainingTick` 只写 market.snapshot + 候选 decision；`captureExecution` 只读 live 主轨的 execution.json。paper shadow 的开/平仓在 `execution-paper.json` / paper-parallel 账本里 → 长期记忆里 12-24 只有 2590 条 decision、**0 条 execution.order** → 河里 12-24 opens/trades/pnl 全是 0。
2. **旧河把“委托意图”当成成交**：历史 execution.order 里大量是 `kind:'order', action:null` 的 intent（entry / risk-derisk / target / stop / flip），旧 river 把所有非 close 都算 opens → 12-18 “140 开仓/46 平仓”实际成交是 **10 开仓/46 平仓**；12-19 旧 2060 开仓 → **29 开仓**；12-20 3048 → **143**；12-21 234 → **20**。这是笔数虚高的根因。
3. **盈亏口径错**：旧代码直接加 `p.pnl`（gross），没扣手续费/资金费，也没把 paper shadow 的止盈平仓算进去。现在统一 `netPnl = pnl - fee - funding`（capture 时写 `pnlNet`），与 autotrain 的 realized 口径一致：12-24 净盈亏 **+43.96U**（autotrain journal 13 笔净合计 43.98；其中本轮新 7 笔 39.10 + 上轮 6 笔 4.88），wins 6 / losses 7。
4. **12-25 没显示**：不是漏了，是当天真的没有采集事件——训练在 12-24 23:11:51 止盈后已 stopped，live 也 stopped，12-25 没有新 tick/成交。旧河只为“有事件的天”建桶，所以今天直接消失。现在**连续日历天都保留**：12-22、12-23、12-25 以 `observed:false` 的灰球显示“无采集”，不再伪装成完整 0 笔成交。12-22/23 是 1.0.114 之前训练盘决策未入库的历史缺口（不补造）；那两天只有持仓、没有平仓，真实已实现盈亏确实是 0。
5. **“未平”**：旧 UI 对任何 `pnl == null` 的订单都写“未平”——包括开仓单。现在开仓单显示 `—`，只有平仓单显示净盈亏；后端 action 也兼容旧 `action:''`（按 pnl/exit/reason 判定 close）。

### B. 经验候选 / 成长度 / Meta Brain
1. **点击 Meta Brain 前候选=0**：候选是“待机械验证队列”；上一批 3 条已被自动验证证伪并清出候选，所以 0 是真实状态；19 条证伪是机械反例（例：“squeeze 入场暂停后期望改善”→ 反向期望 -0.16 高于正向 -0.91 → 自动证伪），保留 7 天作失败记忆，不是系统故障。
2. **点击 Meta Brain 后 3 条候选**：`memory/meta` 只“提出假设”，**不直接晋级**；3 条进入 candidate，等自动机械验证（背景循环每 15 分钟一次，首次 20 秒；也可手动 `/memory/auto-evolve`）。验证结果：晋级 validated / 证伪 falsified / 样本不足保留 candidate。所以候选数会在 0↔N 波动。
3. **成长度“归纳者”与候选 0 的矛盾**：旧 criteria 用“当前 candidate 数 ≥3”算 Lv4 归纳者，候选被证伪/清掉后会从归纳者掉回复盘者；且下一级“检验者”的 `validatingPlus = validating+validated`，candidate 不算“进入验证”。现已改为：
   - Lv4 归纳者按 **“提出过的经验（含已证伪）”≥3**（新增 `proposed` 计数），不会因假设被证伪而掉级；
   - Lv6 沉淀者同口径 need 5；
   - Lv5 检验者标签改为“**已验证/验证中的经验**”≥1，明确 candidate 不算已验证；
   - 成长度页加读法说明（当前 proposed / candidates / validating / validated；下一级卡点）。
4. **实测生命周期**：14:55 Meta Brain 提出 3 条 → 手动跑一轮自动机械验证：3 条全部证伪（attempted3 / validated0 / falsified3 / errors0）；同时 auto-meta 又提出 3 条新候选（去重后当前 candidate 2、falsified 23）。所以页面会看到“候选 3 → 0/2、证伪数 +3、等级波动”，这是机制正常运转，不是数据丢失。

### C. 世界剧本的“命中 / 未中 / 无效”
1. **谁打标签**：`#标签` 由系统按 kind/actor/impact/horizon/assets/source/自动规则自动生成；`命中/未中/无效`（outcome: hit/miss/flat）**只能人工点**——`world/scenarios/outcome` → `recordScenarioOutcome`，系统不会自动判定，也不会因此自动平仓/改单。点错可点另一个标签修正。
2. **含义**：命中=剧本按假设发生（方向/触发兑现）；未中=被证伪/反向；无效(flat)=事件没发生或无法判定 → **不计入 Brier/命中率**。
3. **谁用**：
   - 未结算的已确认剧本 → `scenarioDials`（政策/人物分、6–12 月政策展望 `policy`、`buildStrategyProfile` 的方向/风险倍率/阈值/策略权重/标的 bias；引擎 tick 的 `strategyProfileFromState` 也读它）；
   - 结算后 → 退出未结算拨盘与标的 bias；进入 `scenarioCalibration`：`Brier/命中率 → reliability`（样本≥10 才实质影响自动画像；<10 固定弱影响 0.35）；`outlookFor` 各期限的 calibration；`world/brain.js` 的复盘 lesson（hit→right / miss→wrong / 未结算→pending）。世界页显示 `已对账 N 条 · Brier · 命中率`。
4. **修了一个使用不一致**：旧 `scenarioDials` 与 `profile.symbolBias` 对已结算剧本仍继续计入（点命中/未中/无效只改 Brier，不退出拨盘）。现改为：`scenarioDials` 只算 `confirmed && !outcome` 的未结算剧本（新增 `resolved` 计数）；`profile.js` symbolBias 跳过 `outcome`；已结算仅留校准/Brain。
5. **UI 说明**：世界剧本标题 hint + `data-world-scenario-help` 说明（作用/谁打标签/结算后退拨盘/无效不计 Brier）；每条显示“未结算”或“已结算：命中/未中（可改点其它标签）”。

## 2. 修复内容
1. **capturePaperShadowOrders()**（memory/capture.js + engine.js 每 tick 调用，session stopped 后也跑以便回填）：读 `session-paper.json` + `execution-paper.json`，把 `kind:'trade'` 的 open/close 写入 memory_events(`execution.order`, runId=当时 paper session run，environment=paper, source=paper-shadow)；平仓写 `pnlNet/grossPnl/fee/funding`；5 分钟 stop-flatten 宽限；与旧 12-21 opens 按 key/时间/action 去重；确定性 eventId 幂等。**本次补录 23 条**：12-21 的 3 笔 close + 12-24 的 20 条（7 open + 13 close）。
2. **river（memory/query.js）**：只统计 `kind:'trade'` 或显式 open/close/pnl/exit 的成交，忽略委托 intent；action 兼容旧空值；PnL 用扣费净额；`pnlBasis:'net_after_fees'`、`note`、`captureGaps`、`today`；连续日历天建桶，无事件天 `observed:false`；summary 写“当日无采集事件…”；订单行带 `pnl`（净）、`grossPnl`、`fee`。
3. **UI（client.js）**：时间河说明改为“净盈亏（扣手续费/资金费；未实现浮盈不计）+ 灰球=无采集”；显示 captureGaps 提示；灰球“无采集”；开仓单 `—`、平仓单净盈亏、表头“净盈亏(扣费)”；去掉“未平”。
4. **成长度/经验说明**：经验与验证区新增 `data-exp-legend` 口径说明；Meta 按钮结果提示“待机械验证；提出≠晋级”；成长度区新增 `data-growth-note` 读法；growth.js 用 proposed 计 Lv4/Lv6，Lv5 标签改为已验证/验证中的经验。
5. **世界剧本**：`scenarioDials` 排除已结算（新增 resolved）；`profile.js` symbolBias 跳过已结算；UI hint + `data-world-scenario-help` + 已结算/未结算状态。
6. **测试**：新增 `tests/river-experience-120.test.mjs` 2 项（capture→river 全链路；UI 文案与规则）+ `tests/world-outcome-120.test.mjs` 1 项（未结算驱动拨盘→命中/未中退出拨盘→无效不计 Brier→标签/使用方源码断言）；全量 **812 tests / 811 pass / 1 skipped / 0 fail**。

## 3. 部署后实测（1.0.120 已安装运行）

- **river API（7 天、environment=all）**：
  - 12-18：opens10 / trades46 / 净盈亏 +0.01；12-19：29 / 23 / -0.01；12-20：143 / 250 / -0.32；12-21：20 / 40 / -0.20；**12-24：opens7 / trades13 / wins6 / losses7 / 净盈亏 +43.96U / orders20**（此前 0/0/0）；连续 12-18..12-25；`captureGaps=[2026-12-22, 2026-12-23, 2026-12-25]`；`today=2026-12-25`；`pnlBasis=net_after_fees`。
  - 12-24 订单明细：`close` 动作正确、带净 PnL（如 XIAOMI -2.7472 / MSTU +8.6045，reason=autotrain-stop；AAVE/AEON/ALGO/AMD/ALLO/ARX/BTW session-stop:profit）；开仓单 `pnl:null`（UI 显示 —，不叫“未平”）。
  - UI 实测：时间长河说明/灰球“无采集”/缺口提示可见；`未平` 文案不再出现；12-25 以“无采集”灰球显示。
- **经验/成长度**：手动自动机械验证 3 条旧候选全部证伪（attempted3/validated0/falsified3/errors0）；后台 auto-meta 新提的 2 条随后自动验：BTC trendDown 镜像 → expired（正反差在噪声内）、ETH 镜像降回撤 → candidate（仍待更多数据）；当前 **candidate1 / expired1 / falsified23 / proposed25**。
  - growth：**Lv.4 归纳者**、`提出过的经验（含已证伪）25/3`、下一级检验者 67%、`已验证/验证中的经验 0/1`；说明可见。
  - 规律与验证：legend 可见（候选=待机械验证队列、已证伪=机械反例保留7天、Meta 只提出不晋级）；Meta 按钮提示“待机械验证；提出≠晋级”。
- **世界剧本**：当前 898 条 confirmed（hit2 / unresolved896；尚无 miss/flat）；`已对账 2 条 · Brier 0.1812 · 命中率 100%`（样本<10，reliability 固定 0.35 弱影响）；已结算的 2 条 hit 已退出 policy/actors 拨盘与 symbolBias；世界页 hint + `data-world-scenario-help` 说明可见（命中/未中/无效人工点、谁打标签、结算后退拨盘、无效不计 Brier）。
- 全量 JS：**812 tests / 811 pass / 1 skipped / 0 fail**。
- 提示：12-25 无采集是因为训练已于 12-24 23:11 止盈停止 + live stopped；不是漏采。12-22/23 是 1.0.114 前训练盘决策未入库的历史缺口，只有持仓无平仓，已实现盈亏确为 0；不补造决策。
