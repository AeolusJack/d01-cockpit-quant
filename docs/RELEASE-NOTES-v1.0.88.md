# D-01 Cockpit v1.0.88（已被 1.0.89 取代）

> 1.0.89 引入 YUANSHI-ONE 单一模型 + 持续观察/GPU 增量训练/自动评估落地/回滚。见 RELEASE-NOTES-v1.0.89.md。

# D-01 Cockpit v1.0.88 — 元始「当前预测」低置信行也展示模型原始预测（仓位/净收益/上行/下行不再全是“—”）；净收益改用 netPred、上下行改用 probUp/probDown

2026-12-19 · Windows x64 · **1.0.88 取代 1.0.87（1.0.86/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 为什么「当前预测」仓位/净收益/上行/下行全是“—”

实测 1.0.87 的 `/d01/api/yuanxi/status`（4h 当前 slot 08:00Z）：
- `forecasts` 共 172 行，但 **172 行全是 `reason:"low_confidence"`、`valid:false`、`direction:"flat"`**（当前 slot 最高 confidence≈0.10 < 部署阈值 0.1433）；
- `macroStatusView` 对低置信行只返回 `confidence/prob/probUp/probDown/lowConfDirection`，而 **`size/net/up/down` 固定 null、direction 固定 flat** → 前端 `fmtSize/fmtReturn` 全部输出 `—`；
- 同时发现有效行（高置信）的 `net` 用的是 `sign*conviction`（分数，不是净收益），`up/down` 用的是边际 `prob/1-prob`，不是模型原始 `probUp/probDown`。

也就是说：模型实际对每行都产出了方向、netPred、probUp/probDown；只是**低置信行被状态层清空成 null**，而当前恰好没有任何高置信行。

## 2. 修复（1.0.88）

**后端 `quant/yuanxi/macro.js`**：
- `evaluateMacro` 的低置信候选 `candidateLow` 增加 `netPred`（其余 confidence/prob/probUp/probDown/probFlat/direction 已有）；
- `macroStatusView` 低置信行（仍 `direction:'flat'`, `valid:false`, `highConf:false`, `reason:'low_confidence'`，**绝不变成可交易信号**）增加**仅展示用**原始预测：
  - `predDirection` = 模型原始方向（long/short）；
  - `size` = 按模型原始方向 + confidence 的仓位代理（`sign * min(MAX_MEANINGFUL_ABS_SIZE, max(0.3, 0.3+0.6*confidence))`，与有效行的 size 口径一致；例如 -0.3054）；
  - `net` = 原始 `netPred`（预期净收益，如 -0.00216 → **-0.22%**）；
  - `up` = 原始 `probUp`；`down` = 原始 `probDown`（无则回退 prob / 1-prob）。
- 高置信有效行同步改为：`net = raw.netPred`（真实预期净收益）；`up = raw.probUp`、`down = raw.probDown`（原始上行/下行概率；无 raw 才回退旧值）；size/direction/valid 逻辑不变。
- `signals`/`details`/`prepareYuanxi` 的可交易信号完全不变（低置信仍不产生 signal；`valid:false`）。

**前端 `packages/cockpit/client.js`**：
- 当前预测表：方向列改为显示 `f.predDirection ?? (f.lowConfidence ? f.lowConfDirection : null) ?? f.direction`（低置信行展示模型原始方向“做多/做空”，但状态列仍显示“低置信”，且 `valid=false`）；
- 仓位/净收益/上行/下行四列显示上述原始预测值；低置信单元格加 title：`低置信：模型原始预测（仅展示，不交易）`；
- 表格上方新增提示（`data-macro-forecast-note`）：
  - 全部低置信时：“当前无高置信可交易信号（全部为低置信）：表中方向、仓位、净收益、上行/下行展示的是模型原始预测值，仅作参考、不构成开仓；状态列为‘低置信’。”
  - 部分低置信时：“低置信行同样展示模型原始预测值…仅作参考、不构成开仓；只有状态为有效的行才参与信号。”
- 不改动排序/分页/状态机/信号/风控/执行。

## 3. 实测（1.0.88，约 18:57 本地）

- `/d01/api/yuanxi/status`：`engine:"macro"`, `count:172`, **withValues:172 / withSize:172 / withNet:172 / withUp:172**，`low_confidence:172`（全部低置信，符合当前 slot 行情/阈值），`service:{loopRunning:true, liveState:"running", liveError:null}`。
- 样例（均 `valid:false`, reason low_confidence, 仅展示）：
  - BTCUSDT：方向 **short**（predDirection），size **-0.3296**，net **-0.22%**（netPred -0.002157），up **38.06%**，down **47.91%**，confidence 0.0493；
  - ETHUSDT：short，size -0.3093，net -0.16%，up 42.08%，down 45.20%；
  - SOXLUSDT：short，size -0.3323，net -0.30%，up 42.26%，down 53.02%；
  - SNDKUSDT：long，size +0.3085，net +0.05%，up 45.97%，down 43.13%。
- 前端 DOM 实测「当前预测」第一页 22 行：
  - NVDA：▼ 做空 / 仓位 **-0.3054** / 净收益 **-0.11%** / 上行 **+41.90%** / 下行 **+43.70%**；
  - MUU：▲ 做多 / **+0.3054** / **+0.12%** / **+48.16%** / **+46.36%**；
  - DELL：▼ 做空 / -0.3052 / -0.08% / +42.63% / +44.36%；
  - CRCL：▼ 做空 / -0.3048 / -0.09% / +44.38% / +45.97%；
  - 表格上方显示“当前无高置信可交易信号（全部为低置信）…”提示；状态列低置信；**不再全是横杠**。
  - 截图：`docs/demo/59-macro-forecast-values.png`。
- 说明：当前 slot 没有任何高置信信号（低置信不代表方向一定错；只是未达阈值 0.1433），所以没有新开宏观信号；本次只修展示与字段口径，不改变信号门槛、仓位风控或交易逻辑。

## 4. 测试 / 资产

- 更新 `tests/fullmarket-paper-data.test.mjs`：低置信行断言 `predDirection='long'`、`size>0`、`net` 非空(=netPred)、`up=probUp`、`down=probDown`、`valid=false`；有效行断言 `up/down=probUp/probDown`、`net=netPred`。整套 **10/11 通过**；唯一失败为既有外部数据问题 `perpBars … upstream 400 Binance Invalid symbol`（与本次无关；上一版全量已知 Binance 418/数据类外部失败）。
- 新增 `tests/macro-forecast-ui-values.test.mjs`：后端 raw netPred/probUp/probDown → 低置信展示字段；前端 dispDir/predDirection、低置信 title、提示文案、size/net/up/down 渲染断言；**通过**。
- 定向过滤宏测试 4/4；本轮改动仅 macro.js + cockpit client；全量上一版 729/727/2（本轮未重跑全量）。
- 最终 1.0.88 资产：exe **116,169,812** / SHA-256 `988AC6425FB3C01B84E5DC6D60D7E9A9CB57F939DE2F1225711B5BC4E9442575`；blockmap 121,966 / `F5393E49F82B05D635518E35B8383FEECED824385CE5668C385EDD263D5C3F29`；latest 356 / `378669E3055C12A43E6D1D5F43C5D9B12F4E3AED8C597123BE15623ECEE47CE1`；sha512 `cXTAqm219rKLbWHLxdR4uNEhAG0yPtBuYGh8LrKWTNAHH9BCg3umgUf+hIVMV1/q33fKp+SrVZcx6F/4J06whQ==`；releaseDate `2026-12-19T10:56:34.016Z`；桌面/下载 1.0.88；1.0.87 及更早保留；1.0.64 撤回。

## 5. 当前其它状态（未变）

- D-01 1.0.88：PID 26472 / CDP 9353；7 天宏观 loop 正常（`loopRunning:true, running, lastError:null`，下次边界 12:03Z）；live 4 仓（TAO 空/GOOGL 空/COIN 多/DOT 多）；paper shadow 500U / 7 仓（4 多 3 空）/ opens7 / trades0；autotrain progress 0、journal32。
