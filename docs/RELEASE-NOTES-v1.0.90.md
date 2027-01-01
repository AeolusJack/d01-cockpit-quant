# D-01 Cockpit v1.0.90（已被 1.0.91 取代）

> 1.0.91 新增自进化过程页、经典自动验证恢复、经典×模型加权自适应协调。见 RELEASE-NOTES-v1.0.91.md。

# D-01 Cockpit v1.0.90 — 修复「阶段与信号做多、元始模型做空居多 / BTC·ETH 一个看多一个看空」：识别 v3 ALL 绝对概率做空偏置 → 元始预测加横截面相对方向校准（高置信多空均衡、低置信不再当“做空”），raw 绝对预测保留审计

2026-12-19 · Windows x64 · **1.0.90 取代 1.0.89（1.0.88/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 你看到的现象 & 真实根因

**实测 1.0.89 / active `ys-macro-one-r2` 的原始预测（172 标的）**：
- 原始 `rawDirection`：**short 148 / long 24**；原始高置信 80 个 **全是 short**；`valid:80` 全部做空。
- BTCUSDT：raw short，rawProb **0.4792**，rawConfidence **0.0208**；ETHUSDT：raw short，rawProb **0.4735**，rawConfidence **0.0265**；当前部署阈值 0.02894 → 两者 **都不是有效信号（flat / low_confidence）**，只是低置信参考。
- 阶段与信号/趋势对齐层（独立计算）：BTC `trendUp + classicNet +0.253`、ETH `trendUp + classicNet +0.203` → 都对齐做多（BTC conviction .6719 / ETH .69），并覆盖模型方向；所以 BTC/ETH 出现“阶段看多、元始看空”的观感。
- **根因 1（模型偏差）**：v3 ALL 训练数据下跌样本多、类别不平衡（旧报告测试集 alwaysDown 准确率 52.30%，模型预测 down 约 90%）；模型输出的是 **绝对概率**，天然偏向做空。于是 `prob>0.5` 极少出现 long，阈值以上几乎全是 short；高置信做空大多只是“偏空基准”的放大，不是模型真的对每个标的有强空头 edge。
- **根因 2（展示误导）**：1.0.88 为修“全是横杠”，低置信行也展示 raw 方向/仓位/净收益等——把“低置信偏空参考”显示成“做空”，让 BTC/ETH 看起来像模型明确看空；实际上它们 `valid:false`、不可交易。
- 两个层不是同一算法：阶段/趋势对齐=经典趋势+经典净分；元始=模型预测；两者独立，出现方向不一致很正常；真正下单方向还受趋势对齐/经典/风控/force/balance 层约束。

## 2. 修复（1.0.90）

**A. 元始预测做「横截面相对方向校准」**（`quant/yuanxi/macro.js`，仅当该 slot 有 **≥50 个** 有效 raw 预测时启用；小型测试/旧 4 币池保持原绝对映射）：
- 按全市场 rawProb 从高到低排名：`pct=(n-1-i)/(n-1)`；
  - `pct>0.5` → 相对偏多；`pct<0.5` → 相对偏空；
  - 前 20%（`|pct-0.5|≥0.30`）→ **高置信相对做多**；后 20% → **高置信相对做空**；中间 60% → **低置信参考（flat / 不可交易）**；
  - 仓位：`sign * (0.3+0.6*calConf)`；净收益：**raw netPred − 全市场中位 netPred**（相对市场预期净收益）；上行/下行：相对强度分位 `pct` / `1-pct`（显示为 %）；confidence=分位偏离；threshold=0.30（校准阈值）。
- **raw 绝对预测全部保留**：每行新增 `rawDirection/rawProb/rawConfidence/rawNetPred/rawProbUp/rawProbDown`，顶层 `calibration` 记录 mode/universe/highConfPct/threshold/medianProb/medianNetPred；`evaluateMacro` 的原始 signals/orders **不改**（经典/趋势对齐/风控/force/balance 仍按原逻辑执行）——本次校准的是元始状态/预测展示层，避免把相对校准直接当成真实下单依据。
- **UI**：当前预测表提示改为“方向校准（横截面）：模型绝对概率有做空偏置（训练样本下跌居多，原始预测做空占比高）；方向/仓位/净收益/上行/下行已按全市场概率分位做相对校准——前20%高置信偏多、后20%高置信偏空、中间低置信参考；上行/下行为相对强度分位（%），净收益为相对市场的预期净收益；raw* 保留原始绝对预测。当前高置信 70 个（多空按分位均衡）；低置信行仅参考、不构成开仓。”
- 低置信行 title 改“低置信：横截面相对校准参考（仅展示，不交易）”；状态列仍“低置信 · 不交易”。

**B. 实测 1.0.90（/d01/api/yuanxi/status，r2 当前 slot）**：
- `calibration`: mode `cross_section_relative`, universe 172, highConfPct 0.2, threshold 0.30, medianProb **0.47239**, medianNetPred **-0.00294**；
- 校准后：`predAll long 86 / short 86`（多空完全均衡），**valid 70 = long 35 + short 35**；`rawAll short 148 / long 24` 保留；
- **BTCUSDT**：predDirection **做多**（相对，低置信·不交易），size +0.4070，net **+0.18%**，up 67.84% / down 32.16%；rawDirection short / rawProb 0.4792 / rawConfidence 0.0208 保留；**ETHUSDT**：predDirection **做多**（低置信·不交易），+0.3158，+0.03%，up 52.63% / down 47.37%；raw short / rawProb 0.4735 保留 → **BTC/ETH 现在与阶段/趋势对齐同为偏多**（且明确低置信、不交易）。
- 高置信多头样例：XAU +0.5860 / net +0.22% / up 97.66%；SPCX +0.5298 / +0.45%；XAG +0.5368 / +0.46%；高置信空头：SOXL -0.5193 / -0.42%；ZEC -0.5368 / -0.51%；SOXS -0.5158 / -0.40%；多空各半。
- 元始页实测：BTC/ETH 行显示 `▲ 做多 … 低置信 · 不交易`；SOXL 显示 `▼ 做空 … 有效`；上方显示校准说明；截图 `docs/demo/61-macro-direction-calibrated.png`。

## 3. 诚实边界（重要）

- 这是**横截面相对校准**（消除绝对概率的做空偏置、让高置信多空均衡、低置信不再被当方向），**不是**把模型重训成无偏概率；raw 绝对值仍偏空并保留在 raw* 字段。高置信“相对做多/做空”表示在全市场里相对更强/更弱，不等同于绝对看涨/看跌概率；上行/下行为相对强度分位，不是原始 P(up)/P(down)。
- 真正下单仍由趋势对齐/经典/风控/force/balance 层决定；`evaluateMacro` 原始 signals 未因本校准改变（当前主轨 orders 仍以趋势对齐 long 为主）；元始预测表是相对校准后的参考视图。下一阶段可做：类别平衡损失/先验校准重训，把模型绝对概率本身校平；当前先用横截面校准解决明显偏差与误导，避免把“低置信偏空”当“做空”。
- 训练/自动进化仍按 raw 指标（r2 overall 52.76% / hc 53.27% / net -0.087%）；高置信 53.3% 距 65% 仍远、净收益仍负，不保证盈利。

## 4. 当前状态 / 测试 / 资产

- D-01 1.0.90：PID 43736 / CDP 9363；ONE worker pid 47684 running；active r2；rounds2 accepted；observations 44、observed factors 175；next train 11:52:53Z；live v3 loop r2 running。
- 测试：新增 `tests/macro-calibration.test.mjs` **2/2**；`macro-forecast-ui-values`、`yuanxi-one` 等本轮定向 **6/6** 通过；`fullmarket-paper-data` 上一轮 10/11（既有外部 Binance Invalid symbol）；全量上一版 729/727/2，本轮未重跑全量。
- 最终 1.0.90 资产：exe **116,192,757** / SHA-256 `7769B9CF50C771C6506BF39E275174568208DE724F821D666F1CB72DC3686A4E`；blockmap 121,913 / `89D3D33C71CC6297E5F5818F766BCADB3BCCA3EEC17750883162C33FE3EA7EE0`；latest 356 / `B00617E6C033F7A6C338DC6690CC772AD0A3EE7C628B9A51AC27F1BBBC8434F1`；sha512 `CVVSbr2/ArC+iDCA0lPwZH265oLntReXrkabiHl+htDp9XWK5F5D4kmEKnk7As/cC8CU9gdySMUEkRQk4jfppg==`；releaseDate `2026-12-19T11:42:35.328Z`；桌面/下载 1.0.90；1.0.89 及更早保留；1.0.64 撤回。
