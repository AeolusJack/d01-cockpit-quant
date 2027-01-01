# YUANSHI 接入（engine=ys）

> 分支：`feat/yuanshi-integration` · 实现基线：2026-12-17 工作树。
> **本文是 legacy：`engine=ys`（43 因子、1 小时 bar、8 小时持有）。新默认是统一模型 `engine=yuanshi`（旧值 `unified` 仍可读，归一化为 `yuanshi`），见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)。** 首次使用见 [YUANSHI-QUICKSTART.md](YUANSHI-QUICKSTART.md)；逐周期 `engine=mtf`（legacy）见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)；无 GPU/CPU、规则引擎与运行回退见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)；Project-YUANSHI 侧说明见 [D01_INTEGRATION.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/docs/D01_INTEGRATION.md)。

`engine=ys` 指 Project-YUANSHI 原有的永续模型：1 小时 bar、8 小时持有、43 因子、三 seed 集成（`ys-perps-0.2.0`）。D-01 通过独立运行的 `yuanxi_service` 调用它；到期后由平台按公开行情和资金费计算标签并回传，服务端据此训练挑战者。

## 1. 范围

| 项 | 内容 |
| --- | --- |
| 执行方 | D-01。行情采集、风控、仓位、纸面账本、Binance / OKX 实盘适配器都留在平台侧 |
| 模型服务 | `Project-YUANSHI/yuanxi_service` 本机 HTTP 服务（默认 `127.0.0.1:8787`）；不读交易所密钥，不发单，不读账户 |
| 覆盖标的 | USDT 永续 BTC / ETH / SOL / BNB；`engine=ys` 按执行平台取数（`venue=auto` 时纸面用 Binance，实盘跟随当前执行平台） |
| 默认状态 | `yuanxi.enabled=false`；`advisory` 只记录和展示；`primary` 下被覆盖标的的方向与风险预算折扣由 active 模型决定 |
| 不覆盖 | 510300 ETF 与 29 个合约的离线研究模型不接执行；股票类、贵金属标的继续走旧组合器 |
| 实盘 | 不新增绕过现有实盘闸门的路径；本分支不做真实账户下单验证，默认只跑纸面 |

研究披露：YUANSHI 永续模型在 2026-11 至 12 的样本外研究结果为负（见 [PERPS.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/docs/PERPS.md) 与项目 README）。本集成不自动晋升、不自动开通实盘，模型分数不是收益承诺。验证门是纸面与观察期的挑战者筛选，不是实盘准入证明。

## 2. 进程与模块

```text
D-01（数据、风控、执行）                          Project-YUANSHI（模型服务）
采集器 → yuanshi.observation.v1 ──POST /v1/forecasts──► 校验 / 43 特征 / 三 seed 集成
  ▲                                                             │
  └──── yuanshi.forecast.v1（net/up/down/size/version）◄───────┘
engine → 风控 → paper.step / 原有实盘适配器
  │
  └─ 到期（exit + settleDelayMin）→ 公开行情与资金费算标签 → POST /v1/outcomes → 样本库
  样本达到门槛 → 自动训练挑战者 → 验证门 → shadow →（人工或显式）晋升 → 下一时段生效
```

平台侧 `packages/d01-quant/quant/yuanxi/`：

| 文件 | 职责 |
| --- | --- |
| `protocol.js` | 纯函数：8h 时点、预窗口、时效与 `late`、预测校验、size→信号/conviction/风险折扣、标签计算 |
| `collector.js` | 从公开源整理 observation packet 与 outcome 数据；可注入 HTTP，便于离线单测 |
| `client.js` | 服务 HTTP 客户端：超时、错误、可选 token；不读交易所密钥 |
| `decision.js` | 纯函数：模型与旧组合器的选择、LLM 边界、`closeOnly`、stale/veto 处理 |
| `provider.js` | 编排：预窗口刷新、缓存、自动结算、状态；向引擎返回 signals/covered/stale |
| `learning.js` | 训练、晋升、回退、模型列表的服务调用与本地审计 |
| `index.js` | 对 `/d01/api/yuanxi/*` 路由暴露的 facade |

`engine.js` 只增加可选输入 `market.yuanxi`、构造时的 `closeOnly` 与 sizing bias；`paper.js` 增加 `closeOnly` 平仓分支；`config.js` 增加 `yuanxi` 默认段。其余链路复用。

## 3. 数据流与时点

一次 8 小时决策：

1. **预窗口**：UTC 00 / 08 / 16 入场前 58 分钟（北京时间 07:02 / 15:02 / 23:02 之后）开始准备下一个 `entry`。采集器只取 `ts <= anchor` 的数据，`anchor = entry - 2h`，最后输入 bar 的 `ts == anchor`。
2. **平台 → 模型**：`POST /v1/forecasts`，返回 `direction`、`net/up/down`、`size`、`model_version`、`made_at` 等。
3. **时效**：`late = made_at >= entry`。自动路径拒绝 late；late 只留审计与研究回放。信号在 `[entry, entry + 8h)` 内有效。
4. **主决策**（`enabled && mode=primary`）：
   - 覆盖标的以 active 模型信号为准：`size>0` 做多、`size<0` 做空、`size=0` 目标为空仓；未覆盖标的继续走旧组合器。
   - 风险预算折扣为 `clamp(|size| / 0.60, 0.05, 1)`；实际手数仍由 D-01 风险内核按权益、止损距离、杠杆上限、相关性、集中度与账户级风险计算。
   - 止损与目标来自预测的 `down` / `up`，并继续受移动止损、风险监控、组合风控与 `blockAll` 约束。
   - 模型 `flat` 时平掉该标的并保持空仓；反向信号先平旧仓，下一 tick 再按新方向开仓（tick 约 60 秒）。
   - 信号缺失或过期按 `stalePolicy`：`flatten`（默认）平仓并停开新仓；`hold` 只停开新仓。首次启用时，从未收到过任何预测的标的只禁止新开仓，不主动平旧仓。
5. **执行**：`paper.step` 写纸面账本；实盘仍走原 `submitProposal`、下单前落账、`clientOrderId`、成交确认、对账、自动修复与恢复暂停。模型服务不接触这些步骤。
6. **结算与回流**：预测到期后，平台等待 `settleDelayMin`（默认 120 分钟），再用公开行情与资金费计算标签并回传。服务要求 `label_ready_at >= exit_ms + 1h`（退出 bar 收盘）；`net = exit/entry - 1 - funding_paid`、`up = high/entry - 1`、`down = 1 - low/entry`（`funding_paid` 为正表示多头成本）。
7. **持续训练**：样本达到门槛后自动训练挑战者（默认开）；通过验证门的进入 `shadow`，默认不自动晋升。晋升后下一时段生效，当前时段已封存的预测不变。

关键不变量：

- 预测只使用 `entry - 2h` 及之前的已收盘 K 线；服务拒绝 `bar.ts > anchor` 的 packet。
- 原始预测落盘后不改；补录或修订只能产生新 outcome，或被拒绝。
- 交易信号只来自 active 版本；`shadow` / `rejected` 不参与执行。
- 模型输出经有限值、方向、时效与最小尺寸校验；异常直接弃权，不用默认方向兜底。
- `primary` 模式下 LLM 不能注入或翻转方向。
- 未启用 YUANSHI 时走旧组合器；旧策略、旧账本与既有测试不依赖 Python 服务。

## 4. 服务契约

完整字段、校验规则与状态目录见 Project-YUANSHI 的 [yuanxi_service/README.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/yuanxi_service/README.md)；这里只列 D-01 实际使用的端点。

默认监听 `127.0.0.1:8787`。设置 `YUANSHI_SERVICE_TOKEN` 或 `--token` 后，`/v1/*` 需带 `x-yuanshi-token`，`/health` 可匿名。错误统一为 `{ok:false, error, code?, details?}`。

| 方法与路径 | 作用 |
| --- | --- |
| `GET /health` | 服务状态、active 版本、设备、自动训练/晋升开关、时间 |
| `GET /v1/models`、`GET /v1/models/{version}` | 版本列表与详情（gate、指标、SHA、父版本） |
| `POST /v1/forecasts` | 观测 packet → 三 seed 集成预测并写台账；同 `(entry_ms, venue, symbol)` 幂等，摘要冲突 409 |
| `GET /v1/predictions?status=open` | 待结算预测（`status=all|open|settled|late`） |
| `POST /v1/outcomes` | 平台回传 `{outcomes:[...]}`；服务重算标签，整批原子、幂等，冲突修订 409 |
| `GET /v1/dataset/stats` | 样本、待结算、时间范围、平台/标的分布、late 数 |
| `GET/POST /v1/training/jobs`、`GET /v1/training/jobs/{id}` | 挑战者训练作业、门禁与指标 |
| `POST /v1/models/{version}/promote` / `reject` | 晋升 shadow、回退 archived、拒绝 shadow |

观测 packet 为 `yuanshi.observation.v1`：`entry_ms` 必须是 UTC 00/08/16 边界；序列包含目标平台的 bars/funding、Binance bars/premium/spot、BTC/ETH 持仓与账户比、另一平台 bars，以及 `binance-BTC-bars`、`binance-QQQ-bars`、`binance-XAU-bars`、`BTC-flow`、`ETH-flow`、`VIXCLS`、`DFII10`、`DTWEXBGS`、`DGS10`。时间戳一律 UTC 毫秒、升序、无未来时间戳；价格 > 0、OHLC 自洽。数据缺失或源站失败时整包失败，不补零、不用现货替代永续。

预测响应为 `yuanshi.forecast.v1`：`net/up/down` 是小数收益（`0.0033` = 33bp）；`size` 是 YS 相对仓位 `-0.60..0.60`；`late = made_at >= entry_ms`。相同 `(entry_ms, venue, symbol)` 的重复请求返回同一预测，内容摘要不一致返回 409。

## 5. 平台配置与路由

`config.json → yuanxi` 默认值：

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `false` | 关闭时自动 tick 不采集、不调用；「元始」页手工刷新仍可探测并写台账，但不参与交易 |
| `engine` | `ys` | `ys`：8h 永续；`mtf`：多周期（见另文） |
| `mode` | `primary` | `primary` 主决策；`advisory` 只记录与展示 |
| `baseUrl` | `http://127.0.0.1:8787` | 服务地址；启动脚本会把 CLI 端口写回这里 |
| `token` | `null` | 经现有 secret mask；`D01_YUANXI_TOKEN` 可覆盖 |
| `venue` | `auto` | 纸面用 Binance；实盘跟随执行平台；可显式 `binance` / `okx` |
| `stalePolicy` | `flatten` | `flatten` 平仓并停开；`hold` 只停开 |
| `prewindowMin` | `58` | 预窗口长度（20–120） |
| `settleDelayMin` | `120` | 到期后再等多久结算（0–1440） |
| `requestTimeoutMs` | `7000` | 平台请求服务超时 |
| `minAbsSize` | `0` | `|size| <= minAbsSize` 视为 flat |
| `allowLateResearch` | `false` | 仅研究回放允许 late |
| `autoTrainEnabled` / `autoPromote` | `null` | 仅展示服务实际开关；训练与晋升策略由服务端 `--auto-train` / `--auto-promote` 决定 |

`timeframe`、`horizonBars`、`delaySec`、`graceSec`、`historyBars` 是多周期配置，默认 `12h` / `1` / `5` / `30` / `null`，见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)。

路由：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /d01/api/yuanxi/status` | 只读：启用状态、服务健康、active 版本、覆盖标的、当前预测、模型列表、训练作业、最近错误 |
| `POST /d01/api/yuanxi/config` | 保存非密钥配置；`token` 走掩码保护 |
| `POST /d01/api/yuanxi/refresh` | 手工刷新下一时点；`{allowLate:true}` 仅用于研究/回放 |
| `POST /d01/api/yuanxi/train` | 转发训练；`engine=mtf` 时走 MTF 同步训练 |
| `POST /d01/api/yuanxi/mtf/train` | 拉取 Binance 历史并训练 MTF；`timeframe` / `horizonBars` / `historyBars` / `symbols` / `options` 可覆盖。多周期上下文按基础周期默认集合自动附带，该路由不接收 `contexts` 覆盖（见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md) 3.3） |
| `POST /d01/api/yuanxi/promote` | `ys-*` 走服务 promote；`ys-mtf-*` 走 MTF activate |
| `POST /d01/api/yuanxi/reject` | 拒绝 shadow；MTF 版本不支持 reject，通过重训或 activate 回退管理 |
| `POST /d01/api/yuanxi/settle` | 手工触发一次到期结算；自动流程不依赖它 |

## 6. 训练、验证与晋升

沿用 Project-YUANSHI 的 [docs/quant/Handbook.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/docs/quant/Handbook.md) 第 12–14 节的挑战者流程，不直接改线上权重：

1. outcome 校验：预测存在、时间一致、价格与最高/最低自洽、`label_ready_at` 不早于 `exit_ms + 1h`；首次写入为准，冲突修订拒绝。
2. 样本按 `entry_ms` 排序；训练/验证按入场时点切分，同一时点的全部标的只落在一边。
3. 续训从 active 的三个 seed checkpoint 热启动，冻结 `mean/sd/names/列序`。目标 `[net, up, down] / 0.01` 截断 ±12；smooth L1；AdamW；默认 120 步、batch 32、lr 2e-4、固定随机种子。
4. 默认门槛：总样本 ≥120、训练 ≥60、验证 ≥24；自动训练距上次至少新增 40 条成熟样本。候选验证 smooth-L1 ≤ 基准 × (1 − 2%)，方向准确率 ≥ 基准 − 2 个百分点，全部指标有限。
5. 未过门 → `rejected`，不参与执行；通过 → `shadow`。默认 `autoPromote=false`，挑战者在 shadow 等待人工晋升；显式 `--auto-promote` 才自动切换。晋升只改注册表 active 指针，旧版本保留为 `archived`，可 `promote` 回退。
6. 预测、标签、训练指标、门禁结果、数据摘要与模型 SHA 都留在 `YUANSHI_SERVICE_HOME`（脚本默认 `<state>/yuanxi/service`），可离线复核。

默认门槛只适用于纸面与观察期。上线前仍需按手册做多月、双平台、未参与调参窗口、成本压力、回撤与容量评估。

## 7. 盘面大脑的权限

- 盘面大脑（`llm.js` + `context.js`）继续读取资金、拥挤度、宏观、持仓与策略信号；本集成把 YUANSHI active 版本、预测方向/规模与数据新鲜度加入简报，供其解释盘面与判断风险偏好。
- `primary` 模式下，模型方向与 `size` 是覆盖标的的唯一方向来源。LLM 只能：veto 某个标的新开仓（已有仓位不因 veto 强平）、freeze 新开仓、调整移动止损松紧、输出自然语言解释。LLM 不能修改仓位、杠杆、模型版本、训练门禁或直接平仓。
- per-symbol `adjust` 与 `gateTweak` 在 primary 下被忽略；模型新开仓门槛固定 0.24，是否值得交易由模型 `size` 与成本门槛决定。
- `advisory` 下仍走旧组合器，LLM 旧行为不变。

## 8. 失败与降级

| 故障 | 行为 |
| --- | --- |
| 服务未启动 / 超时 / 5xx | 平台不崩；`status.service` 报错；覆盖标的按 `stalePolicy` 处理，未覆盖标的继续旧组合器 |
| 公开数据源缺失 / 限流 | 采集失败 → 不发 packet；不补零；下一 tick 重试；未过期预测继续有效，过期按 `stalePolicy` |
| packet 因果 / 格式校验失败 | 服务返回 400，不写预测；平台记录错误并弃权 |
| 预测晚于入场 | 记录 `late`，不参与自动交易，可用于研究回放 |
| 模型输出 NaN 或异常尺寸 | 服务拒绝或平台校验失败 → 弃权 |
| 训练进程退出 | 作业重启后标记 failed，active 不变；已落盘预测与样本可恢复；产物原子写 |
| 晋升后模型异常 | 旧版本文件保留，可 `promote` 回退；可先把 `stalePolicy` 调为 `flatten` 或 `hold` |
| 单写者锁丢失 | 既有 423 只读保护生效；只读实例不触发刷新与结算写入 |
| 交易所 / 网络异常 | 原有执行、对账、恢复暂停与自动修复不变；模型侧不绕过 |

## 9. 验证记录（2026-12-17 实现，2026-12-18 校验）

| 检查 | 结果 |
| --- | --- |
| 平台模型桥单测 | `node --test "tests/yuanxi-*.test.mjs"` → 102 / 102 通过（含 `tests/yuanxi-mtf.test.mjs` 11 项、统一模型 collector 11 项、UI 10 项、`tests/yuanxi-scripts.test.mjs` 4 项等；与本文直接相关的是 YS 协议/采集/决策/缓存/桥接测试） |
| 服务单测 | `python -m unittest discover -s yuanxi_service/tests -p "test_*.py"` → 179 tests OK（121 YS + `yuanxi_service/tests/test_mtf.py` 45 + 统一模型 `test_unified.py` 13） |
| 跨进程 E2E | `node scripts/yuanshi-e2e.mjs` → PASS：真实 Python 服务 + Node 客户端；预测 → 标签 → 训练 → 门禁 → `shadow` → promote → rollback，训练后与晋升前 active 未变 |
| 全量回归 | `node --test "tests/*.test.mjs"` → 411 项：410 pass；1 fail 为本机未授予 Windows 符号链接权限的 `import-export` 用例（环境问题，不是本次改动） |
| 真实公开数据预窗口 smoke（`engine=ys`） | `node scripts/yuanshi-live-smoke.mjs BTC`；entry 2026-12-17T16:00Z，`made_at` 15:02:20Z → `late=false`；direction=long、size=0.566996、net=0.7907%、up=1.4354%、down=0.5760%，有效至 2026-12-18T00:00Z；active `ys-perps-0.2.0` |
| 历史研究 | 2026-11-01 至 12-16 共 3,973 条合约预测，扣费后组合为负（见 [PERPS.md](https://github.com/AeolusJack/Project-YUANSHI/blob/feat/yuanshi-integration/docs/PERPS.md)）。本轮只验证在线链路，不改变该结论 |

`engine=ys` 的 16:00Z smoke、legacy `engine=mtf` 的 12h/4h 记录、统一模型 `engine=yuanshi` 的 4h/8h/12h 记录是三套模型的结果，不要互相引用。MTF 的记录见 [YUANSHI-MULTI-TIMEFRAME.md](YUANSHI-MULTI-TIMEFRAME.md)（旧 12h 纸面记录来自无上下文基线；带上下文 12h 为 `ys-mtf-12h-1b-20261217-163941`）；统一模型的真实结果、GPU 与缓存见 [YUANSHI-UNIFIED.md](YUANSHI-UNIFIED.md)。

## 10. 限制

- 未验收：真实账户下单、真实资金费结算（只做纸面与公开数据）、多个完整月的候选晋升观察。
- 验证门只基于一段历史留出；研究结果为负，不能据此推断未来收益。
- `engine=ys` 只覆盖 8 小时网格与 43 因子；其他周期使用 legacy MTF 或统一模型，权重、因子与标签口径不同，不能混用。1.0.54 起 `config.json` 出厂 `engine` 为 `yuanshi`；旧状态/旧配置可能仍是 `ys`，需要时显式切回；`ys` 保留为 legacy，仍走 CPU。运行回退（无模型信号时用 `rules`/`flat`）与 `engine=rules` 见 [RUNTIME-COMPATIBILITY.md](RUNTIME-COMPATIBILITY.md)。
- 数据依赖公开接口，可能限流或变更；失败即弃权，不补数据。
- 实盘仍由用户按 D-01 原流程显式开启；本分支不会自动开启实盘，也不构成投资建议。
