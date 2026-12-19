# 风控 / 仓位限制全部可调拨盘（1.0.72）

> 位置：量化 → 运行台 → 账户与持仓下方 → **「风控 & 仓位限制拨盘」**（全宽；paper / live 都显示，默认展开，可折叠）。
> 原则：**全部限制可手动改**，每项有推荐值 + 影响说明 + 简单例子；默认/推荐只是建议；滑杆/数字框 → 「保存并热生效」。
> 实时生效：`POST /d01/api/controls/apply` 写 `config.risk / config.sizing / margin.leverage / yuanxi.control.entryThreshold`；D-01 session loop **每 60 秒**调用 `loadConfig()`（`engine.js buildSnapshot`），所以**下一 tick 生效，无需重启/重开仓**；已有持仓不重算、不自动平仓/加仓；已开始的冻结倒计时不追溯；风控动作/冻结从下次触发用新时长。保存不停止当前 run；唯一例外是手动点“停止”/模式切换。

## 1. 拨盘清单（UI 单位 → 配置字段）

### 组合闸门（限制新开 / 总风险）
| 拨盘 | 配置字段 | 范围（推荐） | 怎么影响 / 例子 |
|---|---|---|---|
| 最大同时持仓数 | `risk.maxPositions` | 1–20（6） | paper 引擎与组合 kernel 共用；达上限新开被 `max-positions` 拒绝，不自动平仓。现 5 个：调到 6 仍最多 6；调到 8 才允许第 6–8 个（仍受热度等闸门）。 |
| 组合止损热度上限 | `risk.maxHeatPct` | 2–20%（8%） | `heat = Σ每仓(到止损距离×数量)`；`heat/权益 > 上限` → `portfolio.block` → `blockAll` 新开全拦；>75% 上限还 `scale 0.5`。现 0.49U/5.98≈8.2% > 8% 正是它拦新开；调到 9% 本条不拦（仍受其它闸门）；调到 7.5% 更严。**实测 8→7.5：下一 tick 决策链 reason 从 8.4%>8% 变为 8.4%>7.5%。** |
| 组合总名义上限 | `risk.maxPortfolioNotionalPct` | 50–400%（150%） | 组合总名义/权益上限；超过→block；与 `maxGrossPct`、`maxLeverage` 取较小值。现 2.44U/5.98≈40.8%；150%≈8.97U。要放到 200% 需同时提 maxGrossPct、maxLeverage。 |
| 单市场最大持仓数 | `risk.maxPerMarket` | 1–20（8） | 同市场（crypto/us/cn）持仓上限；现 crypto 5。调到 4→该市场不加；调到 10→更多。 |
| 同方向最大持仓数 | `risk.maxSameSide` | 1–20（10） | 做多/做空任一侧上限；现空单 5；调到 4→不加空。 |
| 单因子/相关同向热度上限 | `risk.maxFactorHeatPct` | 1–12%（4%） | `entryRoom` 同因子/相关同向共享止损风险；权益 6U×4%=0.24U 共享额度；已用越多新单 riskRoom 越小；调大可放宽。 |
| 单标的保证金占用上限 | `sizing.maxSymbolPct` | 5–50%（20%） | 单标的保证金 ≤ 权益×此%；×逐仓杠杆=名义上限；20%×6U×10x=12U；现最大 0.60U。调大会更集中。 |
| 最大总敞口（名义/权益） | `sizing.maxGrossPct` | 50–300%（150%） | `sizeEntry` 总名义上限，与 maxPortfolioNotionalPct、maxLeverage 取 min；150%×6U=8.97U；现 2.44U。 |
| 组合总杠杆上限（名义/权益） | `sizing.maxLeverage` | 1–5×（1.5×） | 不是逐仓杠杆；总名义/权益；与 maxGrossPct 取 min；1.5×6U=8.97U；调到 2× 且其它上限≥200% 才允许 12U。 |
| 最小下单名义 | `sizing.minNotional` | 1–100U（25U） | 低于→`below-min-notional`；小账户缩放：<20U 0.25U、20–100U 0.5U、100U+ min(此值,5%权益)。6U 实际 0.25U；1000U 门槛 25U。 |
| 逐仓杠杆倍数 | `margin.leverage` | 1–20x（10x） | 只影响新开保证金/强平价；已有仓位不重算；0.56U 名义@10x=0.056U 保证金；20x=0.028U 但强平更近；推荐 5–10x。 |
| 模型入场 conviction 阈值 | `yuanxi.control.entryThreshold` | 0.10–0.80（0.24） | model_primary / blend 入场门槛；模型自身高置信阈值(报告自带, 12h≈0.1433)是另一回事；只影响新开。现 top .754 > .24 入选；调到 .8→被挡；调到 .3→更多边际信号入选。 |

### 风控触发与动作（负向 / 正向 / 冷却 / 冻结）
| 拨盘 | 配置字段 | 范围（推荐） | 怎么影响 / 例子 |
|---|---|---|---|
| 负向风险动作 | `risk.negative.action` | derisk / freeze / notify / stop（derisk） | derisk=每次减半；freeze=暂停新开 N 分钟；notify=仅提示；stop=停本轮。现 3 个 regimeFlip→derisk；改 freeze→不减仓但暂停新开；改 notify→只提示。减仓仍受 `minPositionPct` 保留下限。 |
| 负向·回撤阈值 | `risk.negative.drawdownPct` | 0.2–15%（2.5%） | 本轮权益从峰值回撤≥此%触发；现 0.167% 未到；调到 0.1% 立刻触发；推荐 2.5%。 |
| 负向·3bar 速度阈值 | `risk.negative.velocityPct` | 0.1–10%（1.2%） | 近 3 点权益速度 ≤−此%触发；现 −0.167% 未到；调到 0.1% 会触发。 |
| 负向·资金费率阈值 | `risk.negative.fundingApr` | 10–500%（120%） | 持仓需付资金费且 |APR|≥此值触发；现未触发；调低更敏感。 |
| 负向·基差阈值 | `risk.negative.basisBps` | 5–200bps（45） | 持仓 |基差|≥此值触发；现未触发。 |
| 正向风险动作 | `risk.positive.action` | notify / lock / freeze / stop（notify） | notify 仅提示；lock 锁半仓利润；freeze 暂停新开；stop 停本轮；现 notify。 |
| 正向·回吐阈值 | `risk.positive.givebackPct` | 0.1–10%（1.2%） | 峰值利润回吐≥此%触发；需先达到 armPct；现未触发。 |
| 正向·回吐保护启动阈值 | `risk.positive.armPct` | 0.2–20%（1.5%） | 峰值利润≥此%才启用回吐保护；现未达到。 |
| 风控减仓冷却 | `risk.cooldownMinutes` | 0–120 分（20） | derisk/lock 后冷却；期间不重复部分减仓；重启以账本最近 risk 交易时间继续计；0=每 tick 都可减（危险）；现 20。 |
| 风控冻结时长 | `risk.freezeMinutes` | 1–240 分（45） | 负向 freeze / 极端模式 freeze 暂停新开时长；从下次触发起；已开始倒计时不追溯；现 45。 |
| LLM 大脑冻结时长 | `risk.brainFreezeMinutes` | 1–240 分（20） | LLM overlay 返回 riskPosture=freeze 时暂停新开；仅 LLM 启用时；不影响 risk freeze；现 20。 |

### 单标的 / 风险预算（配合上方「仓位拨盘」）
| 拨盘 | 配置字段 | 范围（推荐） | 怎么影响 / 例子 |
|---|---|---|---|
| 基准单笔风险预算 | `sizing.riskPerTrade` | 0.1–10%（1%） | 有效风险 = max(本值, 小/中账户地板)；风险预算=权益×有效风险×regime×bias；影响风险硬上限/trace；自动目标仓位主要由 15% 目标决定。6U 时 1% 被 5% 地板盖住（无感）；地板降到 2% 后本值 1% 仍被 2% 盖；本值调到 3% 才生效。 |
| 小账户(<20U)风险地板 | `sizing.smallBookRiskPct` | 0–20%（5%） | 权益<20U 风险预算地板；与 riskPerTrade 取 max；现 5%×6U=0.30U 风险预算；调到 3%→0.18U（若基准≤3%）；影响硬上限/预算，不直接改 0.9U 目标名义。 |
| 中账户(20–100U)风险地板 | `sizing.mediumBookRiskPct` | 0–10%（2%） | 20–100U 地板；与 riskPerTrade 取 max；当前 6U 不适用；50U 账户 2%→1U 预算；调到 3%→1.5U。 |
| 极端止损风险硬上限倍数 | `sizing.riskHardCapMult` | 1–5×（2） | 自动目标名义 ≤ 权益×有效风险×此倍数×entry/stopDistance；只压极宽止损。6U×5%×2=0.60U 风险；20% 止损→名义≤3.0U；现目标 0.9U 不触发。 |
| 风控减仓保留下限 | `sizing.minPositionPct` | 1–20%（5%） | 部分减仓后剩余名义 < max(0.1U, 权益×此值) → 跳过 derisk/lock；也是自动仓位下限与流动性不足跳过阈值。现 5%×5.98=0.30U；DOT 减半剩 0.28U<0.30 → 跳过（现况）；调到 4%→0.24U→允许减半但仓位更小；调到 8%→0.48U→更早停止减仓。 |
| 自动仓位目标上限 | `sizing.maxPositionPct` | 10–60%（30%） | 自动推荐目标上限；手动拨盘独立（5–40%，不受此上限）；现 30%；调到 10%→自动最多 10%（约 0.6U）。 |
| 最大 24h 成交额参与比例 | `sizing.maxVolumeParticipationPct` | 0.01–1%（0.05%） | 单笔名义 ≤ 24h成交额×此比例；若上限 < 权益×minPositionPct → `liquidity-too-low` 跳过。6U 无影响；10万U 账户遇 300万U 成交额×0.05%=1500U<5000U→跳过；调到 0.2%→6000U 可进但滑点风险↑。 |

## 2. 保存/生效机制

1. UI 每项滑杆+数字框；「保存并热生效」→ `POST /d01/api/controls/apply`，body 为 `{risk:{...},sizing:{...},leverage,entryThreshold}`；API 做范围 clamp，写 `saveConfig({risk, margin})`、`saveSizing(sizing)`、`yuanxi.control.entryThreshold`；`logEvent kind=controls action=apply`。
2. 下一 tick（session loop 每 60s；`buildSnapshot` 内 `const config = loadConfig()`）重新加载；`engine` 用新值计算：`assessRisk`（阈值/动作）、`riskReaction`（动作类型）、冷却/冻结时长、`portfolioRisk`（maxPositions/maxHeatPct/maxPortfolioNotionalPct/maxPerMarket/maxSameSide/maxFactorHeatPct）、`applySizingPolicy`（maxPositions/maxLeverage）、`sizeEntry`（目标/风控硬上限/小中账户地板/流动性/maxSymbolPct/maxGrossPct/minNotional/杠杆）、`controlEntryThreshold`（entryThreshold）。
3. **不重启、不停止 run、不重开已有仓位、不加仓**；改上限/阈值不会自动 resize 已有 5 个实盘仓；已有持仓的止损/目标不变。已开始的 risk freeze 倒计时不追溯；`cooldownMinutes` 改成 0 等值立即从下次风险动作评估起用；`freezeMinutes`/`brainFreezeMinutes` 从下次触发用新值。`entryThreshold` 改动不影响已持有仓位，只影响下一次入场判断；`margin.leverage` 只影响新开。
4. 手动保存时可「填入推荐值（不自动保存）」；默认加载当前生效值（不是强制重置）。`GET /d01/api/controls` 返回当前 risk/sizing/leverage/entryThreshold + recommended + effective:'next_tick'，可用于核对。
5. 真实生效验证（1.0.72，CDP 9283）：live 当前 5 实盘仓、组合止损热 8.4% > 8%；保存 `maxHeatPct 7.5` → 下一 tick 决策链 TAO reason 变为 `组合止损热 8.4% > 7.5%`（tickTs 1797603404756）；再保存回 8，`/d01/api/controls` 确认 maxHeatPct=8，config 8；`positionMode=manual / singlePositionPct=0.3`（用户手动 30%）保持未被覆盖。没有因为这次操作开/平任何仓。

## 3. 当前状态与推荐（约 22:20 本地）

- live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、engine=macro、control=model_primary；1.0.72 PID 16684 / CDP 9283。
- 真实 5 个空单：DOT 1（0.5639）、ETHFI 1（0.3734）、FARTCOIN 3（0.067312，曾部分减仓）、ICP 0.2（1.438，曾部分减仓）、EIGEN 24（0.07328，新开 1.76U，手动 30% 目标）；权益≈5.99U；`opens=6 / trades=1 / partialCloses=3`。组合止损热≈10.68% > 8% → 新开被 `portfolio_block` 拦截；`risk.negative.action=derisk` 由 3 个 regimeFlip 触发，但 `minPositionPct=5%`（0.30U）使小残余的部分减仓被跳过；`frozen=false`。`maxPositions=6` 不是瓶颈（现 5/6）。22:18 你在交易所侧平 EIGEN 后，reconcile 自动平账曾因 `takerBps`→`feeBps` 字段错导致 `pnl/equity=null`；1.0.72 已修（`feeBps:0` + closePosition 容错 + loadState 自愈），当前 `paper.json equity=5.99`，`/snapshot` 200，loop 恢复。
- 当前 `sizing.positionMode=manual`、`singlePositionPct=0.30`（你在拨盘手动设的 30%，本面板保存不会覆盖）；`minPositionPct=.05`、`maxPositionPct=.30`、`riskPerTrade=.01`、`smallBookRiskPct=.05`、`mediumBookRiskPct=.02`、`riskHardCapMult=2`、`maxSymbolPct=.20`、`maxGrossPct=1.50`、`minNotional=25`、`maxLeverage=1.5`、`leverage=10`、`entryThreshold=.24`。
- 要放行第 6 仓：把 `maxHeatPct` 调到 > 当前热度（例 9–10%），或先把现有热度降到 8% 以下；提醒：调高上限=允许更高总止损风险（0.49U 约 8% 权益，若全止损约亏这么多）；当前 30% 手动仓位会让新仓名义 ≈1.79U（10x 保证金≈0.18U；20% 止损约亏 0.36U），请自行决定是否配合调低单标的拨盘/加热度上限。
- 模型自身高置信阈值（v2 12h≈0.1433，v3 0.0278 等）来自模型报告，不是本轮风控拨盘；`v3` 未激活、v3 无 edge/65% 未达不变；不保证盈利。
