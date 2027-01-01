# D-01 Cockpit v1.0.91（已被 1.0.92 取代）

> 1.0.92 完成经典策略首次真实自动晋级（5m六标的篮子4h验证，tuning 1.35/2.10→1.23/1.91），并附系统论文。见 RELEASE-NOTES-v1.0.92.md。

# D-01 Cockpit v1.0.91 — 自进化过程页（经典 × ONE 自然语言，最近/归并）+ 经典策略自动验证恢复 + 经典×模型加权协调（相反不摆烂，自适应权重 0.35–0.65）

2026-12-19 · Windows x64 · **1.0.91 取代 1.0.90（1.0.89/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 一块地方看两者自进化过程（自然语言 · 最近/归并）

量化页新增 **「自进化」页签**（运行台 / 自动训练 / **自进化**；训练页也有“查看自进化过程 →”）：
- 顶部自然语言汇总：`截至…：经典策略候选累计38个（等待4h窗口32 · 已验证6 · 已自动晋级0 · 拒绝6）；ONE 自动进化3轮（通过并落地3 · 拒绝0），当前 active r3，下轮训练20:23；协调权重 classic 0.52 / model 0.48（0.35–0.65 边界，略偏模型）。以下只展示最近10条明细，更早约36条已归并。`
- **协调权重卡**：经典/模型权重条 + 自适应元控制理由 + 四条规则（单边/同向/相反/如何学习）+ 最近权重调整记录；
- **过程痕迹时间线**：经典候选（观察中/验证通过/已晋级/拒绝/学习步幅）、ONE 模型每轮（指标/门控/自动落地或拒绝/回滚）、权重调整，统一自然语言；默认最近6条，展开更多；更早归并入汇总计数（不把几十上百条全铺开）；
- **经典策略卡**：计数、机制说明、最近5个候选自然语言（拟调权重、样本、4h窗口剩余时间、验证通过/拒绝数值与原因、学习步幅）、更早候选归并；
- **ONE 模型卡**：active/parent/指标、自动轮数通过/拒绝、每轮门控与落地、观察次数/因子数/下轮训练、更早归并；
- API：`GET /d01/api/evolution/self`、`POST /d01/api/evolution/self/tick`（手动检查一轮经典验证+元控制）；调度器每5min与经典验证一起跑；
- 截图：`docs/demo/62-self-evolution-trace.png`、`docs/demo/63-self-evolution-classic-verified.png`（实测 `hasSelfevo/hasSummary/hasCoord/hasRecent/hasClassic/hasModel` 全部为真）。

## 2. 经典策略自进化：恢复自动验证（此前被两个 bug 卡死），但本轮未晋级（如实）

**修掉的卡点**：
- 旧验证窗口 **168h（7天）** + `minTrades:10` → 运行中永远等不到，35+候选全部“等待”；
- `evaluateCandidate` 硬要求 `source === 'binance-perp'`，但现在 `perpBars` 实际走 **okx-swap** → 即使窗口到期也永远报“验证需要连续完整同场所小时线”；现在接受任一单一一致来源（binance-perp 或 okx-swap）。
- 改为 **4h 独立前瞻窗口 + minTrades 2**，并保留压力净收益>0、回撤≤基线、净收益>max(0,基线)的四重门控；每轮最多验证6个（避免一次30+网络回放）；旧权重/旧 trace 保留回滚。
- 元学习“如何学习”：`evolveFromJournal` 增加 **学习步幅 stepScale** = (0.45+0.55×样本信心)×(1−0.35×近期拒绝率)，限制 0.35–1.0；权重单次≤±8%、范围 0.65–1.58；stop/target 小幅并有界；同参数不重复造候选；候选记录 `meta.stepScale/理由`，自然语言可见。实测当前步幅从0.76降到0.773→后续因拒绝率下降再调；不会小样本猛调/连续失败还加大步幅。
- **实测 12:00Z 首次自动验证**：checked 38，**verified 6**，promoted 0，waiting 32，errors 0；6个到期候选全部 `insufficient`：4h BTCUSDT 前瞻 **0 笔交易、net -35.15 与基线相同**（`venueSource: okx-swap`）→ 未过“交易≥2/净收益超基线”门控，**没有为了好看强行晋级**。经典旧权重仍为 trend/…=1.6、tuning 1.35/2.1。
- 诚实边界：经典策略当前“自动验证/拒绝/学习步幅/过程记录”已真实运转，但 **尚未产生一次成功晋级**；根因是候选仅把 8 个策略权重同比例下调（归因 `strategyIds` 几乎每笔都含全部8策略→无相对差异）、tuning 在样本<50时不变 → 前瞻行为与基线相同/4h BTC无交易。下一步需要：按 strategy contributions 做相对归因、更活跃的验证篮子/周期（如15m/多标的）或影子前瞻，才能真正让经典权重差异化并出现晋级；本轮不虚报。

## 3. 经典 × 模型协调：加权、自适应、相反不摆烂

**引擎执行层**（`quant/ensemble.js` + `engine.js`，paper shadow 同步同一决策）：
- 经典腿 = 趋势对齐/经典净分（direction+conviction+classicNet）；模型腿 = 元始有效高置信信号（direction+modelConviction）；**低置信/无效的模型腿不参与**（BTC/ETH 等低置信不会被当空头否决经典多头）。
- 规则：
  - **单边有观点** → 跟有观点的一边（缺席方不否决）；模型独有信号仓位×0.85；
  - **同向** → 权重加权平均强度，仓位×1.05（≤1.15）；
  - **相反** → 加权净分 `(wc×经典强度 − wm×模型强度)/(wc+wm)`、平均 `|净|`：
    - 平均 ≥ **0.08** → 跟加权胜方，**仓位×0.55**（缩仓但不摆烂）；
    - 平均 <0.08 但一方强度≥0.50 → 跟强侧、仓位×0.33 小仓试探；
    - 仅双方都弱/打平 → 才观望。
- **自适应权重**（元控制，`scripts/self-evolve.mjs` 每5min写 `state/self-evolve.json`，引擎每tick读取）：
  - 经典 edge = 近40笔 journal 胜率−0.5（当前37.5%→edge -12pp）；ONE edge = (overallAcc−0.5)×0.6 + (高置信acc−0.5)×0.4（r3 → +3.0pp）；
  - 目标权重 = 0.5 + 1.5×(经典edge−模型edge)，向0.5收缩35%，**硬边界 0.35–0.65**；学习步幅=0.10×样本广度×(1−0.4×近期拒绝率)，0.03–0.25；平滑后写入；默认 classic .60/model .40；
  - 实测权重变化：0.60→0.5802→0.5624→0.532→**0.5191**（model 0.4809）；理由自然语言完整记录；不会一边倒，也不装作两者一样好；
  - 一键回滚：ONE previousActive、经典 strategy trace/旧权重（`strategy-profiles.json` + trace）保留。
- **实测快照（1.0.91，11:56Z）**：172标的 `signal.engine='ensemble'` 全部 172；ensemble 方向 flat77 / **short67 / long28**；**conflicts 12** 全部按加权执行（无 conflict→flat）；示例 DOT：经典 long 0.69×0.5624=0.388 vs 模型 short 0.65×0.4376=0.284 → 净+0.105/平均0.105≥0.08 → 跟经典 long、仓位×0.55，理由写入 `item.ensemble.reason`；model-only short（AAVE/AEON/AKE 等）允许×0.85；tick 新鲜、`tickError:null`、`recovery blocked:false`、`reconcile ok remote:4`。
- 注意：模型腿仍使用**有效高置信原始信号**（不是1.0.90的相对校准展示）；经典/模型方向相反时按上述加权，不再被 `conflictAction=flat`/trendAlign 覆盖成“直接观望”。下单仍过原风险/热度/仓位/force/balance 硬闸门。

## 4. ONE 模型自进化（继续运行）

- 1.0.91 实测自动进化已 **3 轮全部通过并自动落地**：r1→r2→**r3 `ys-macro-one-r3-20261219-115255`**（parent r2；active r3）；r3 指标约 overall 52.74% / 高置信 53.29% / net -0.087%；下轮训练 **20:23**；observations 40+、175观察因子；live v3 loop 使用 r3；previousActive r2 可回滚。
- 自进化页显示每轮指标、门控理由、自动落地/失败回滚、更早轮次归并；与权重自学习联动（ONE edge 提升→权重略偏模型，但上限0.65）。

## 5. 测试 / 当前状态 / 资产

- 新增 `tests/ensemble-selfevolve.test.mjs` **3/3**：ensemble 全分支（单边/同向/相反加权胜方缩仓/近打平强侧试探/双弱才flat/权重边界）；元控制权重有界、自然语言视图、最近/归并、经典候选 NL、模型轮次；引擎/影子/端点/页面/调度接线；经典4h验证来源接受OKX；元步幅/权重边界。
- 本轮定向 `ensemble-selfevolve` 3/3 通过；`macro-calibration/macro-forecast-ui-values/yuanxi-one` 上一轮 6/6；本轮未重跑全量（上一版729/727/2）；经典验证实际调用成功（OKX源，verified6）。
- 当前：D-01 1.0.91 PID 47996 / CDP 9365；ONE worker pid 47684（running）；active r3；rounds 3 accepted；weights .52/.48；live v3 loop r3；classic candidates 38（waiting32/rejected6/promoted0）；next train 20:23。
- 资产：exe **116,209,786** / SHA-256 `C737FFE5E646B1FF8195FDA90E609A181704C814B75530C94554B1624D08BFBD`；blockmap 121,950 / `BC86176F3A45157BED7DACA1B0DFF6840C940A3AF47E10A9EFCBDE11D8435C77`；latest 356 / `2FD005673AB5154A645755D88956DCFC12318576A7CA592C048DDEB3018AB621`；sha512 `pJkidewDioljO8dyzu3qmFYZEjXmcGotUQDpIhBMAbfKGPvH5h+fjXz9hC6nyaaLjQe/xqbjf9z1xrLbcMF9ng==`；releaseDate `2026-12-19T11:53:42.491Z`；桌面/下载 1.0.91；1.0.90 及更早保留；1.0.64 撤回。
