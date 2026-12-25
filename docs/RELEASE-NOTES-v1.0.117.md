> **已被 1.0.118 取代（holdout 14d→5d、每日一轮全量、lr/epochs 调整；117 的“模型无效”口径与审计修复继续生效）**

# 1.0.117 — “训练与审计 模型无效” 排查：不是前面 bug 的后遗症，是口径 + 审计记录不刷新

> 用户问：“训练与审计里面记录全都有个提示是‘模型无效’，是前面的问题导致的，还是正常提示？”

## 1. 结论（先回答）

**不是前面训练样本/自进化/实盘模拟那几轮 bug 导致的，也不是模型进程挂了。** 这是三件事叠在一起：

1. **r206 trial 是 13:31:02Z 中途上线的**，当前 12h 预测时段从 12:00Z 开始（entryMs=12:00Z，至次日 00:00Z）。live 模型只在时段边界预测；trial 部署后补出的第一批判定属于 **mid-slot / late**，1.0.109 的迟到闸门（lateGrace=15min）会拒绝（或 raw 置信度不足）→ 执行层 `model.valid=false`、`fallback=flat`。r206 live loop 正在等 **nextTickAt=16:03:00Z（本地 12-25 00:03）** 的下一个边界；到点按时产出新预测后才会有可交易的 raw 高置信信号。live 会话本身也仍是 stopped，所以即使高置信也只是 waiting。
2. **“模型无效”是审计标签写得过于吓人**：它只是 `model.valid===false` 的展示。真实原因分两种：
   - `low_confidence`：模型有输出但置信度未达门槛（172 条中的大多数）；
   - `no_valid_forecast`：预测存在但执行层没有有效原始信号（迟到/过期/版本切换/等待下一时段；127 条高置信校准行属于此类）。
   校准视图（`/yuanxi/status` 的 cross-section relative，高置信 70/172）**只用于展示**，不改执行；执行层仍用 raw highConf，因此 rawHigh=0 → `prepareMacro` signals=0 → `item.yuanxi.valid=false`。所以当前确实是“无有效可执行模型信号→fallback flat”，但**不等于模型崩了**。
3. **审计日志确实有个展示 bug**：trace 去重键原来是 `(slot,key,version,controlMode,action)`，**没包含 model.valid / highConf / staleReason / fallback / reasonCode**。13:32 写下一批 invalid 记录后，后续 tick 即使模型状态/校准/原因变了，也是同 key → 不更新；所以“训练与审计”一直卡在 13:32 那批“模型无效”记录上。这是真问题，本版修掉。

### 现场数据（1.0.117 修复前）
- `decision-traces.jsonl` 300 条：128 条 r34 @12:34:31Z + 172 条 r206 @13:32:13Z；`modelPresent=300`、`modelValid=0`、`highConf=127`（r34 57 + r206 70）、`fallbackFlat=300`。
- `staleReason`：`low_confidence=173`、`no_valid_forecast=127`。
- `actions`：waiting 291 / rejected 9；`reasons`：session_not_running 291 / order_rejected 9。
- 当前 `/yuanxi/status`：ONE active r206 trial、liveLoop running（lastTickAt 13:58Z）、172 条校准预测（valid 70/highConf 70/low 102，`calibrated=true`，`source=macro_live_calibrated`）；但 engine snapshot：`yuanxi.signals=0`、`item.yuanxi.valid=false`、`reason=no_valid_forecast`；live 会话 stopped(manual)。`macro/live/forecasts.jsonl` 仍是 12-23 的 r34 旧文件（mtime 12-23 08:04Z），r206 loop ticks=0，等 16:03Z 边界。

## 2. 修复

1. **说人话的标签**：`训练与审计` 行不再统一显示“模型无效”，而是：
   - `模型低置信（未达门槛）`（low_confidence，灰色）
   - `模型无有效预测（等待/迟到/过期/版本）`（no_valid_forecast，警示色）
   - `模型无有效信号`（其他）
   校准/执行语义不变，只是不再把“低置信/等时段”说成模型坏了。
2. **模型信号摘要**：`训练与审计` 顶部新增一行 `模型信号：present X/Y · valid X · 高置信 X · fallback flat X · 低置信 X · 无有效预测 X`，以及口径说明：`modelValid=false = 执行层暂无有效原始预测（低置信/等待下一时段/迟到/过期/版本），不是模型崩溃；校准后的 highConf 仅展示，不改变执行`。
3. **审计记录刷新**：trace 去重键加入 `model.valid / model.highConf / staleReason / arbitration.fallback / reasonCode`；模型状态或原因变化会追加新记录（ring 保留最新 300），不再卡在时段内第一份 invalid 快照。旧记录保留，新 tick 后最近 20 条反映当前状态。
4. rawLog 行增加 `modelStaleReason / modelCovered`，统计增加 `modelStaleReasons / lowConfidence / noValidForecast`；`rawLog.modelNote` 随 `/memory/concept` 返回。

## 3. 验证 / 测试
- 新增 `tests/audit-label-117.test.mjs` 3 项：readTraceLog 正确统计 staleReason、UI 标签/摘要/口径、去重键包含状态字段且旧公式已移除。
- 全量 JS：**802 tests / 801 pass / 1 skipped / 0 fail**。
- 部署后验证：`/memory/concept` rawLog 行带 modelStaleReason、stats.lowConfidence=173/noValidForecast=127；UI 行显示“模型低置信/模型无有效预测”而非“模型无效”；摘要 present 300/300、valid 0、高置信 127；下一 tick 起按新 key 追加当前记录；16:03Z 边界后如 raw 高置信恢复，会出现 `valid=true` 记录与 `模型有效`（不再提示）。
- 说明：当前 valid=0 是真实执行状态（raw 高置信 0 + live stopped），不是让 UI 假装修好；本版修的是**误导文案与审计不刷新**，模型是否给出可交易信号仍由 16:03Z 后新预测与 raw 阈值决定。

## 4. 发布后实测（1.0.117 已安装运行）
- 重启后强制 tick（14:04:06Z）：`decision-traces.jsonl` mtime 更新、rawLog.updatedAt=14:04:06Z；新去重键已生效，追加当前状态记录。
- rawLog.stats：`modelPresent=300 / modelValid=0 / highConf=127 / fallbackFlat=300 / lowConfidence=173 / noValidForecast=127`，与修复前现场一致（说明数据没变，变的是展示与刷新）。
- UI（演化 → 训练与审计日志）实际文本：
  - 摘要：`模型信号：present 300/300 · valid 0 · 高置信 127 · fallback flat 300 · 低置信 173 · 无有效预测 127`；
  - 口径说明可见；展开最近 20 条：旧的全量“模型无效”已消失（`hasOld=false`），行内显示“模型低置信（未达门槛）”/“模型无有效预测（等待/迟到/过期/版本）”。
- 当前真实状态不变：ONE active `ys-macro-one-r206-20261224-122555`（trial）；liveLoop running，等待 nextTickAt **16:03Z（本地 00:03）** 边界；engine signals=0；live 会话 stopped(manual)；r206 的“有效”要等边界后 raw 高置信预测出现，本版不伪造 `valid=true`。
- 全量 JS：**802 tests / 801 pass / 1 skipped / 0 fail**。
