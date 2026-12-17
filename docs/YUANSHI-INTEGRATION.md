# YUANSHI × D-01 融合设计

> 状态：实现基线（v0.3.x 集成分支）
> 目标仓库：`AeolusJack/Project-YUANSHI`（模型与训练） + `AeolusJack/d01-cockpit-quant`（数据、风控、执行、AI 大脑）

## 1. 先给结论

**采用“外部模型服务 + 平台触手”的进程边界，而不是把两套代码揉成一个仓库。**

```text
┌───────────────────────── D-01 Cockpit（平台 / 触手 / 风控）─────────────────────────┐
│  行情采集器 ──► 结构化 observation packet ──┐        ┌── 风控内核 ──► 纸面账本         │
│  因子/资金费/宏观/ETF/持仓                        │        │                 │              │
│                                                  ▼        │                 ▼              │
│  YUANSHI bridge：采集 → 调用 → 时效校验 → 主决策注入 → 执行 ──► Binance / OKX（已有适配器）│
│       ▲                  │                  │                                          │
│       │                  │                  ├──► 平仓/成交/行情结果 ──► outcome        │
│       │                  │                  └──► 模型预测落盘（审计、回放、训练）          │
│       │                  ▼                                                             │
│  AI 盘面大脑（已有、边界受限）：盘面分析、风险偏好、veto/freeze/trail；不拥有方向与仓位     │
└───────┼─────────────────────────────────────────────────────────────────────────────────┘
        │ HTTP（仅 localhost 或受信内网；可加 token）
        ▼
┌───────────────────────── YUANSHI Service（外部模型应用 / 大脑）────────────────────────┐
│  Packet 校验（因果/列序/时效）→ 复用 perps.features → 三 seed 集成 → size/up/down 预测   │
│  模型注册表：active / shadow / archived / rejected；版本、SHA、父版本、数据摘要            │
│  预测台账 → 成熟标签 → 样本库（JSONL）→ 自动训练挑战者 → 验证门 → 人工/显式晋升 → 回退     │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

这样划分的原因：

1. **模型保持独立可训练、可替换、可回退。** YUANSHI 的 PyTorch 网络、特征构造和训练脚本留在原仓库；
   D-01 不需要引入 Python 运行时也能继续单独运行（未启用 YUANSHI 时完全走旧逻辑）。
2. **平台继续是唯一的数据与执行触手。** 采集、归一化、账户、风控、仓位、对账、成交确认都在 D-01；
   YUANSHI 服务不碰交易所密钥、不发单、不读账户。它只接收平台整理好的数据、输出预测。
3. **两端可独立测试。** 服务用 Python 单测和 HTTP 测试；平台用 Node 单测 + 契约测试；再跑一次真实的跨进程冒烟。
4. **兼容旧行为。** `yuanxi.enabled=false` 是默认值；启用后也可选 `advisory` 只观察。所有旧策略、旧账本、
   MCP、桌面应用和既有测试不依赖 Python 服务。

> 安全边界：本次集成**不新增任何绕过 D-01 现有实盘闸门的路径**。`trading.mode/liveEnabled/密钥`、单写者锁、
> 风险内核、对账、`blockAll`、人工接管等仍然生效。默认只跑纸面；真实账户下单仍由 D-01 原有执行层完成。
> YUANSHI 研究本身在 2026-12 的样本外结果为负（README/PERPS.md 已披露），因此本集成默认不自动晋升、
> 不自动实盘，也不把模型分数当作收益承诺。

## 2. 现有代码里真正能复用什么

### Project-YUANSHI

| 资产 | 复用方式 |
| --- | --- |
| `perps/features.py` 的 43 因子/24 小时/8 小时标签口径 | 服务端原样调用 `features()`，避免 JS/Python 两套特征实现漂移 |
| `perps/ledger.py::sizes` | 服务端原样输出 `size`（相对仓位 0..0.60）；平台映射为风险预算折扣 |
| `artifacts/perps/model-{41,42,43}.pt` | 启动时导入为 `ys-perps-0.2.0` active 版本 |
| `perps/train.py` 的标准化/训练目标 | 续训沿用：均值/方差/列序冻结，smooth L1，目标 /0.01 并截断 ±12 |
| `docs/quant/Handbook.md` 第 12–14 节 | 持续训练门、时间边界、候选晋升和回退原则 |

`artifacts/perps/yuanshi-perps.mjs`、`quant/*` 的 510300 模型不直接用于币安/欧易执行：
510300 是 A 股 ETF 研究，平台没有其执行适配器。本轮可执行接入只覆盖 **USDT 永续里的
BTC/ETH/SOL/BNB**；510300 保留为离线研究，不伪装成加密信号。

### d01-cockpit-quant

| 资产 | 在本集成中的角色 |
| --- | --- |
| `quant/engine.js::evaluate/buildSnapshot` | 主决策注入点；模型信号覆盖组合方向，但保留平台风控/止盈止损/对账 |
| `quant/paper.js::step` | 新增 `closeOnly`（模型 target=0 / 信号失效时按市价平仓），其余账本逻辑不动 |
| `quant/execution.js`、`venue.js`、`venue-okx.js` | 既有 Binance / OKX 实盘适配器，原样承接模型触发的开平仓 |
| `quant/config.js` | 新增 `yuanxi` 配置段（默认关闭）；密钥走现有 masked-secret 机制 |
| `quant/llm.js` + `context.js` | 大模型大脑继续只做盘面分析、风险偏好、veto/freeze/trail；不注入方向 |
| `quant/bars.js` / `net.js` | 数据源与代理候选；YUANSHI 采集器复用 `net.js` 的直连/代理回退 |
| `archive/strategies/*.mjs` | 旧自定义策略继续工作；`advisory` 模式下可与 YUANSHI 并存 |

## 3. 数据流（一次 8 小时决策）

1. **准备窗口**：UTC 00/08/16 前 58 分钟（北京时间 07:02 / 15:02 / 23:02 之后）开始准备下一次入场 `B`。
   平台采集器收集模型所需的原始序列，做因果截断后组装为 `yuanshi.observation.v1` packet。
2. **平台 → 模型**：平台调用 `POST /v1/forecasts`。服务校验 packet、构造特征、跑当前 active 三 seed 集成，
   写预测台账，返回 `yuanshi.forecast.v1`（mu / up / down / size / model version / 时效）。
3. **时效闸门**：平台记录 `made_at`。`made_at >= entry_ms` 的预测标为 late，只留审计/回放，不作为自动交易信号；
   `now >= entry_ms` 或 `now < entry_ms` 或超过 `entry_ms + 8h` 的信号均不可交易。
4. **主决策**：`yuanxi.enabled && yuanxi.mode === 'primary'` 时：
   - 覆盖的标的必须以有效模型信号为准；模型 `size>0` 做多、`size<0` 做空、`size=0` 目标为空仓；
   - 模型未覆盖的标的（如 NVDA、A 股）继续走旧组合器；
   - 平台把 `|size|/0.6` 作为该标的的风险预算折扣（0.05..1），实际手数仍由 D-01 风险内核按权益、
     止损距离、杠杆上限、相关性、集中度和账户级风险计算；模型不能突破平台上限；
   - 止损/目标来自模型预测的不利/有利波动（`down`/`up`，夹在合理区间内），并继续受移动止损、
     世界分、风险监控、组合风控和 `blockAll` 约束；
   - 模型给 `flat` 时平掉该标的并保持空仓；出现反向信号时先平旧仓，下一 tick 再按新方向开仓（tick 间隔最多 60s）；
   - 信号缺失/过期时按 `yuanxi.stalePolicy`：`flatten`（默认，先平仓并停开新仓）或 `hold`（不开新仓，旧仓由止损管理）。
     唯一的引导期例外：某个标的从未收到过任何预测时，只禁止新开仓、不主动平旧仓，避免在时段中间首次启用
     主决策时把原有经典仓位立刻打掉；首次预测落盘后，过期/缺失才按上述策略处理。
5. **执行**：`paper.step` 生成开平仓意图；纸面写入本地账本，实盘仍走原 `submitProposal`、下单前落账、
   clientOrderId、成交确认、对账、自动修复与恢复暂停。模型服务不接触这些步骤。
6. **结算与回流**：平台从服务拉取未结算预测；当预测的退出时刻过去且数据成熟（默认再等 2 小时），
   平台用公开行情/资金费计算 `net/up/down` 标签，调用 `POST /v1/outcomes`。服务校验后落入样本库。
7. **持续训练**：服务在样本达到门槛后自动启动挑战者训练（默认开启自动训练、关闭自动晋升）；
   训练只使用 `label_ready_at <= job.created_at` 的样本，按时间切分训练/验证，绝不随机打乱。
   通过验证门的候选进入 `shadow`，等待人工在平台/API 一键晋升；也可显式开启 `--auto-promote`。
8. **下一时段**：晋升后下一次准备窗口自然使用新 active 版本；当前时段已封存的预测不变。旧版本保留，可一键回退。

### 关键不变量

- 预测只使用 `B-2h` 及之前的已收盘 K 线；`anchor = B - 2h`，最近一根输入 bar 的 `ts == anchor`。
  服务拒绝任何 `bar.ts > anchor` 的 packet；平台采集器也只取 `ts <= anchor` 的数据。
- 原始预测一旦落盘不可修改；补录/修订只能产生新的 outcome 或拒绝，不覆盖历史预测。
- 交易信号必须来自 active 版本；shadow/rejected 版本不参与自动执行。
- 任何模型输出都经过有限值/方向/时效/最小尺寸校验；异常直接弃权，不用默认方向兜底。
- LLM 永远不能注入或翻转方向；`primary` 模式下 per-symbol `adjust` 被忽略，只保留 veto/freeze/trail/风控闸门。
- 未启用 YUANSHI 时，`evaluate` 的结果与旧实现逐字段一致（除新增可选 `yuanxi` 元数据为 null）。

## 4. YUANSHI Service 契约

默认监听 `127.0.0.1:8787`，无外部依赖（除 numpy/torch）。`YUANSHI_SERVICE_TOKEN` 设置后，所有 `/v1/*`
需带 `x-yuanshi-token`；`/health` 可匿名用于探活。请求体上限 8 MB，超时由平台控制。

### 4.1 观测 packet

```json
{
  "schema": "yuanshi.observation.v1",
  "entry_ms": 1793491200000,
  "venue": "binance",
  "symbol": "BTC",
  "series": {
    "binance-BTC-bars": [[ts, open, high, low, close, volume, quote, taker_buy_quote]],
    "binance-BTC-funding": [[ts, rate]],
    "binance-BTC-premium": [[ts, premium]],
    "binance-BTC-spot": [[ts, open, high, low, close, volume, quote, taker_buy_quote]],
    "BTC-oi": [[ts, oi, long_short_ratio]],
    "okx-BTC-bars": [[ts, open, high, low, close, volume, quote, taker_buy_quote]],
    "binance-QQQ-bars": [[ts, open, high, low, close, volume, quote, taker_buy_quote]],
    "binance-XAU-bars": [[ts, open, high, low, close, volume, quote, taker_buy_quote]],
    "BTC-flow": [[available_ms, usd_million]],
    "ETH-flow": [[available_ms, usd_million]],
    "VIXCLS": [[available_ms, value]],
    "DFII10": [[available_ms, value]],
    "DTWEXBGS": [[available_ms, value]],
    "DGS10": [[available_ms, value]]
  }
}
```

- `entry_ms` 必须是 8 小时 UTC 边界（00/08/16）；`anchor = entry_ms - 2h`。
- 需要提供的 series 键由目标决定：目标 venue 的 bars/funding；Binance 的 bars/premium；crypto 的 Binance spot；
  BTC/ETH 的 OI/账户比；另一平台的 bars（跨平台价差）；固定参考 `binance-BTC-bars`、`binance-QQQ-bars`、
  `binance-XAU-bars`；`BTC-flow`、`ETH-flow` 与四个宏观序列。
- 时间戳一律 UTC 毫秒；数组按时间升序；价格 > 0；OHLC 自洽；无未来时间戳（见不变量）。
- 平台采集器会缓存本次刷新内重复的 URL/序列；数据缺失/源站失败时宁可整包失败并让平台弃权，不补零、不用现货替代永续。

### 4.2 预测响应

```json
{
  "ok": true,
  "forecast": {
    "schema": "yuanshi.forecast.v1",
    "prediction_id": "pred_0123456789abcdef",
    "model_version": "ys-perps-0.2.0",
    "entry_ms": 1793491200000,
    "anchor_ms": 1793484000000,
    "exit_ms": 1793520000000,
    "made_at": 1793487900000,
    "late": false,
    "venue": "binance",
    "symbol": "BTC",
    "direction": "long",
    "net": 0.0033498,
    "up": 0.0051252,
    "down": 0.0044649,
    "threshold": 0.0022697,
    "strength": 0.2419,
    "size": 0.14514,
    "features": 43,
    "features_digest": "sha256...",
    "warnings": []
  }
}
```

- `net/up/down` 为小数收益（0.0033 = 33bp）；`size` 为 YS 相对仓位（-0.60..0.60）。
- `late = made_at >= entry_ms`。平台自动路径拒绝 late；手工研究刷新明确标记。
- 相同 `(entry_ms, venue, symbol)` 的重复请求幂等返回同一预测；若内容摘要不一致返回 `409`，不覆盖。

### 4.3 其他端点

| 方法与路径 | 作用 |
| --- | --- |
| `GET /health` | 服务状态、active 版本、设备、自动训练开关、时间 |
| `GET /v1/models` | 版本列表（active/shadow/archived/rejected）与摘要 |
| `GET /v1/models/{version}` | 版本详情：SHA、父版本、训练/验证指标、门禁、样本数、时间 |
| `POST /v1/models/{version}/promote` | 晋升 shadow 或回退到 archived 版本（必须门禁通过或 bootstrap） |
| `POST /v1/models/{version}/reject` | 拒绝 shadow 候选 |
| `POST /v1/forecasts` | 观测 packet → 预测（写台账） |
| `GET /v1/predictions?status=open` | 未结算预测（平台按 `exit_ms + settleDelay` 结算） |
| `POST /v1/outcomes` | 批量提交 `{prediction_id, entry_ms, exit_ms, entry_price, exit_price, high, low, funding_paid, label_ready_at}`；幂等 |
| `GET /v1/dataset/stats` | 样本数、待结算数、时间范围、平台/标的分布、late 数 |
| `GET /v1/training/jobs` / `GET /v1/training/jobs/{id}` | 训练作业列表/详情（指标、门禁、产物版本） |
| `POST /v1/training/jobs` | 手动触发；可带保守的覆盖参数（测试/研究用）；样本不足返回 409 |

所有错误统一 `{ok:false, error, code?, details?}`；HTTP 400 校验/因果错误，401 鉴权，404 不存在，409 幂等冲突/样本不足，
422 不可晋升，500 内部错误。

## 5. 平台侧模块

```text
packages/d01-quant/quant/yuanxi/
├── protocol.js   纯函数：8h 时点、时效、预测→信号、预测→止损/目标、仓位映射、标签计算
├── client.js     服务 HTTP 客户端（超时、错误、可选 token；不读交易所密钥）
├── collector.js  从公开源整理 observation packet / outcome 数据（可注入 HTTP，便于测试）
├── decision.js   纯函数：模型/经典组合器选择、LLM 边界、closeOnly/stale/veto 更新策略（可离线单测）
├── provider.js   单例编排：预窗口刷新、缓存、自动结算、状态；给引擎返回 signals/covered/status
├── learning.js   训练/晋升/回退/模型列表的服务调用与本地审计
└── index.js      对 index.js 路由暴露的 facade
```

`engine.js` 只增加一个可选输入 `market.yuanxi`，以及更新构造时的 `closeOnly` 和 sizing bias；
`paper.js` 只增加 `closeOnly` 平仓分支；`config.js` 增加 `yuanxi` 默认段。其余链路复用。

### 5.1 配置（`config.json` → `yuanxi`）

```json
{
  "enabled": false,
  "mode": "primary",
  "baseUrl": "http://127.0.0.1:8787",
  "token": null,
  "venue": "auto",
  "stalePolicy": "flatten",
  "prewindowMin": 58,
  "settleDelayMin": 120,
  "requestTimeoutMs": 7000,
  "minAbsSize": 0.0,
  "allowLateResearch": false,
  "autoTrainEnabled": null,
  "autoPromote": null
}
```

- `enabled=false`：自动 tick 不采集、不调用、不影响任何旧策略；驾驶舱状态页的“立即刷新”仍可显式触发一次
  探测/研究刷新（写入台账，但不参与交易），便于启用前检查数据链路。
- `mode='advisory'`：采集与预测照常落盘，只展示，不覆盖旧组合器。
- `stalePolicy='flatten'|'hold'`：只作用于被模型覆盖、当前无有效信号的标的。
- `venue='auto'`：纸面用 Binance 公开数据（与纸面行情一致），实盘跟随当前执行平台；可显式指定 `binance|okx`。
- `token` 通过现有 secret masking 处理；也支持环境变量 `D01_YUANXI_TOKEN` 覆盖。
- `autoTrainEnabled` / `autoPromote` 为 `null` 时驾驶舱展示**模型服务的实际开关**（服务由 `--auto-train` /
  `--auto-promote` 控制，是权威来源）；这两项不是驾驶舱的隐式控制开关，避免“设置页显示关闭但后台仍在训练”的错觉。

### 5.2 路由

- `GET /d01/api/yuanxi/status`（只读）：启用状态、服务健康、active 版本、覆盖标的、当前预测、最近错误、模型列表、训练作业。
- `POST /d01/api/yuanxi/config`：保存非密钥配置（enabled/mode/baseUrl/venue/stalePolicy 等）；`token` 走掩码保护。
- `POST /d01/api/yuanxi/refresh`：手工刷新下一时点；`{allowLate:true}` 仅用于研究/回放，明确标记 late。
- `POST /d01/api/yuanxi/train`：转发服务训练接口；作业列表随 `GET /d01/api/yuanxi/status` 返回。
- `POST /d01/api/yuanxi/promote`、`POST /d01/api/yuanxi/reject`：转发并留本地事件。
- `POST /d01/api/yuanxi/settle`：手工触发一次到期结算（自动流程不依赖它）。

`status` 返回（节选）：`{ok, config:{enabled,mode,baseUrl,venue,stalePolicy,prewindowMin,settleDelayMin,hasToken,...},
service:{ok,error,activeVersion,autoTrain,autoPromote,device,version}, coverage:{venue,keys,covered},
forecasts:[{key,label,venue,symbol,modelVersion,entryMs,validUntilMs,madeAt,ageMin,late,valid,upcoming,direction,size,net,up,down,conviction,reason}],
models:[{version,status,created_at,parent,gatePassed,promotable,metrics,gate}], jobs:[...], dataset, prewindow, lastRefresh, lastOutcomeCheck, lastError}`。
`net/up/down` 为原始小数（0.0033 = 33bp），前端自行乘 100；`size` 为相对仓位 -0.60..0.60。

### 5.3 启动

```powershell
# 终端 A：模型服务（CPU 即可）
cd C:\path\to\Project-YUANSHI
python -m yuanxi_service serve --port 8787 --home C:\path\to\state\yuanxi\service
# 终端 B：平台侧一条命令（自动找同级的 Project-YUANSHI 与 .venv）
cd C:\path\to\d01-cockpit-quant
.\scripts\start-yuanshi.ps1
# 若本机执行策略禁止运行 .ps1：
# powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-yuanshi.ps1
```

macOS/Linux 用 `scripts/start-yuanshi.sh`。脚本只启动模型服务，不会打开实盘或自动晋升；服务默认 `auto_train=true`、
`auto_promote=false`，可用 `--no-auto-train` / `--auto-promote`（脚本开关 `-NoAutoTrain` / `-AutoPromote`）覆盖。
两个仓库放在同一父目录时脚本自动发现；也可用 `YUANSHI_REPO` / `YUANSHI_PYTHON` / `YUANSHI_SERVICE_HOME`
（或 `D01_YUANXI_TOKEN` / `YUANSHI_SERVICE_TOKEN`）显式指定。

## 6. 训练、验证与晋升

沿用 `docs/quant/Handbook.md` 的原则，把“持续训练”做成**可审计的挑战者流程**而不是直接改线上权重：

1. 平台回传的每条 outcome 校验：预测存在、时间一致、价格/最高/最低自洽、`label_ready_at` 不早于
   `exit_ms + 1h`（退出 bar 收盘），首次写入为准；冲突修订拒绝。
2. 样本库按 `entry_ms` 排序；训练/验证按入场时点切分，同一时点的全部标的只落在一边，避免同 slot 泄漏。
3. 续训以 active 三 seed 权重为初值，冻结 `mean/sd/names/列序`；只更新权重。目标 `y = [net, up, down] / 0.01`，截断 ±12，
   smooth L1，AdamW，小步数（默认 120 步、batch 32、lr 2e-4）。每一步/每个 seed 固定随机种子。
4. 验证门默认：
   - 总样本 ≥ 120，验证样本 ≥ 24，训练样本 ≥ 60，且每次自动训练距上次至少新增 40 条成熟样本；
   - 候选验证 smooth-L1 ≤ 基准 × (1 − 2%)；
   - 候选方向准确率不低于基准 − 2 个百分点；
   - 全部指标有限、候选输出非 NaN。
   未通过 → 版本标记 `rejected`，不被执行使用；通过 → `shadow`。
5. 默认 `autoPromote=false`：挑战者在 `shadow` 等待人工一键晋升；显式 `--auto-promote` 才会自动切换。
   晋升只改注册表 active 指针，保留旧版本文件；`POST /v1/models/{prev}/promote` 可回退。
6. 所有预测、标签、训练指标、门禁结果、数据摘要、模型文件 SHA 都留在 `YUANSHI_SERVICE_HOME`，可离线复核。
7. **诚实限制**：默认门槛只适用于纸面/观察期；它不是实盘准入证明。真正上线前仍需按手册做多月、双平台、
   未参与调参窗口、成本压力、回撤和容量评估。平台不承诺收益。

## 7. AI 大脑的角色

- 既有 D-01 盘面大脑继续读取资金、拥挤度、宏观、持仓与策略信号；本集成把 YUANSHI active 版本、
  预测方向/大小、数据新鲜度加入简报，供它做盘面解释与风险偏好判断。
- 在 `primary` 模式下，模型方向与 `size` 是唯一的方向来源；LLM 只能：
  - veto 某个标的新开仓（已有仓位不因 veto 被强平）；
  - freeze 新开仓（原有 20 分钟/all 逻辑）；
  - 调整移动止损松紧；
  - 输出自然语言解释，进入审计/事件流。
- LLM 的 per-symbol `adjust` 与 `gateTweak` 在 primary 模式下被忽略（不叠加到模型预测、不改变模型信号；
  模型新开仓门槛固定 0.24，模型自己的 size/成本门槛已决定是否值得交易）。LLM 不能修改仓位、杠杆、
  模型版本、训练门禁或直接平仓；veto/freeze/trail 与全部平台风险闸门仍生效。
- `advisory` 模式仍走旧策略；AI 大脑的旧行为不变。

## 8. 失败与降级

| 故障 | 行为 |
| --- | --- |
| 服务未启动/超时/5xx | 平台不崩；`status.service='error'`；covered 标的按 `stalePolicy` 处理；旧策略在其他标的继续 |
| 公开数据源缺失/被限流 | 采集失败 → 不发 packet；不补零；下一 tick 重试；已有未过期预测继续有效；过期按 stalePolicy |
| packet 因果/格式校验失败 | 服务 400，不写预测；平台记录错误并弃权 |
| 预测晚于入场 | 记录 `late`，不参与自动交易；可用于研究回放 |
| 模型输出 NaN/异常尺寸 | 服务拒绝/平台校验失败 → 弃权 |
| 训练中进程退出 | 作业标记中断（重启后 `running/queued` → `failed`）；active 不变；样本/预测已落盘可恢复；训练产物原子写 |
| 晋升后模型异常 | 保留旧版本文件；通过 `promote` 回退；平台监控实时信号新鲜度/错误率，异常时 stalePolicy 可先降为 flat |
| 平台单写者锁丢失 | 既有 423 只读保护生效；只读实例不触发刷新/结算写入 |
| 交易所/网络异常 | 原有执行、对账、恢复暂停、自动修复逻辑不变；模型侧不绕过 |

## 9. 验证计划

1. **Python 单测**：packet 因果校验、特征输出有限/列序、预测幂等/冲突、标签计算、outcome 校验与幂等、
   训练门、晋升/回退、注册表持久化、自动训练触发。
2. **Node 单测**：时点/时效/late、size→conviction/风险映射、model plan 几何、标签计算、collector 因果截断与
   必需 series、provider 预窗口刷新/缓存/过期/服务故障、`closeOnly` 与 `evaluate` 主决策覆盖。
3. **跨进程冒烟**：启动真实 Python 服务（CPU torch）+ Node 客户端；合成/真实 packet 预测 → 结算 → 训练 →
   晋升 → 回退；验证旧 active 不变直到晋升。
4. **回归**：`node scripts/bundle-client.mjs --check`、`npm test`、`scripts/isolated-check.mjs`；
   未启用 YUANSHI 的旧测试全部通过。
5. **纸面观察**：先 `enabled=true, mode=advisory` 观察预测/时效/覆盖率；再纸面 primary；实盘仍由用户按
   原有流程显式开启，本分支不做真实下单验证。

### 9.1 本次验收记录（2026-12-17）

| 检查 | 结果 |
| --- | --- |
| 模型服务单测（真实 artifacts 权重，临时 home） | `python -m unittest discover -s yuanxi_service/tests -p "test_*.py"` → **121 tests, OK**（54s） |
| 平台模型桥单测 | `node --test "tests/yuanxi-*.test.mjs"` → **72 tests, 72 pass**（protocol 22、collector 19、client 6、decision 8、paper 4、provider 7、UI 6） |
| 跨进程 E2E（真实 Python 服务 + Node 客户端） | `node scripts/yuanshi-e2e.mjs` → **PASS**：64 个合成 packet/标签 → 训练 job 完成 → gate passed → `shadow` → promote → rollback，active 验证一致；训练后/晋升前 active 未变 |
| 真实公开数据预窗口 smoke | `node scripts/yuanshi-live-smoke.mjs BTC`（entry **2026-12-17T16:00Z**，`made_at 15:02:20Z`）→ `late=false, onTime=true`；direction=long，size=0.566996，net=0.7907%，up=1.4354%，down=0.5760%，valid 至 2026-12-18T00:00Z；服务 active `ys-perps-0.2.0` |
| 真实采集/特征互操作 | 真实 16:00Z packet（binance/BTC、okx/ETH、binance/SOL）通过服务 `validate_packet`，特征 `(24,43)` 全有限、digest 非空 |
| 旧功能回归 | 全量 `node --test "tests/*.test.mjs"` → **381 tests, 380 pass, 1 fail**；唯一失败是本机未授予 Windows 符号链接权限的 `import-export` 用例（同一用例在 GitHub Windows runner 的基线/本次 CI 均通过）。另外顺手修复了基线在 Windows 必现的两个 `data-lifecycle` 测试问题（路径分隔符断言与未关闭的 SQLite 单例），见第二条提交 |
| GitHub Actions | Project-YUANSHI `yuanxi-service` workflow：success（push + PR）；D-01 `test` matrix push run（`ubuntu-latest` / `windows-latest` / `macos-latest` × Node 22/24）全部通过；PR run 的 Ubuntu/Windows 已通过，macOS 仍在排队 |
| 静态检查 | `node scripts/bundle-client.mjs --check` 通过；`node --check client.js`、`packages/d01-quant/index.js` 等通过 |

> 未验收：真实账户下单、真实资金费率结算（只做纸面/公开数据）、多个完整月的候选晋升观察。按第 9 节计划，
> 上线前需先用 `advisory` → 纸面 `primary` 运行并人工复核；本分支不会自动开启实盘。

## 10. 实施顺序

1. YUANSHI Service（注册表/推理/台账/outcome/训练/晋升/HTTP）。
2. 平台协议与采集器（先离线 fixture/合成数据测试）。
3. 平台 provider + 引擎/paper 接入 + 路由。
4. 模型视图 UI + 文档 + 启动脚本。
5. 统一测试、跨进程 E2E、GitHub 分支/PR。
