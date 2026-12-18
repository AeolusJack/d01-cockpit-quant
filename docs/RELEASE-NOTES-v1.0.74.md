# D-01 Cockpit v1.0.74（已被 1.0.75 取代）

> 1.0.75 增加多空均衡/对冲、市场权重/配额、固定名义；1.0.74 的时段/形态辅助全部包含。见 RELEASE-NOTES-v1.0.75.md。

# D-01 Cockpit v1.0.74 — 时段与形态辅助层（美股盘前/开盘 V 反扫、周末高抛低吸、1h 放量回踩不破）+ 可见面板 + 19 项拨盘

2026-12-18 · Windows x64 · **1.0.74 取代 1.0.73（1.0.72/1.0.71/1.0.70/1.0.69/1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.73 的平仓按钮/列对齐/自动锁盈。

## 1. 新增辅助层（不替代模型/风控，作为补充；只影响新开仓）

新 `quant/playbook.js`（纯函数 `evaluatePlaybook`）+ `engine` 在每 tick 模型/风控之后、`paper.step` 之前应用；`snapshot.playbook` 返回；UI 全宽 **「时段与形态辅助」** 面板（量化 → 运行台，账户下方；`data-playbook`）。**只调新开仓的 conviction/仓位/止损宽度/拦截追单；不覆盖模型方向、不动已有仓、不替代风控；止损/锁盈/手动平仓照旧。**

### A. 美股盘前 / 开盘后高波动窗口（防上下 V 反扫）
- 默认 **07:30–11:30 America/New_York**（按你的口径：07:30–10:30 = 盘前，10:30–11:30 = 刚开盘；周一至周五；时区/起止/分界可拨盘改）。当前 `America/New_York` 10:48 → 显示“开盘后生效”。
- 窗口内新开：**仓位 ×0.70**（自动/手动目标均乘）、**入场 conviction 门槛 +0.03**（0.24→0.27）、**止损宽度 ×1.20**（20%→24%，与缩仓配合：止损亏损约 0.7×1.2=0.84 倍原值）、**V 反扫追单保护**：1h 振幅或 |现价−1h开盘| ≥ **2.0×ATR** → 该标的本 tick 新开被 `us_volatile_chase_guard` 拦（已有仓/平仓不动；等回踩确认）。不追大振幅，避免被上下插针扫掉。
- 为什么：盘前薄、开盘前后流动性切换，常见先拉后砸/先砸后拉；更大的实际波幅会让固定止损被扫、追单买在针尖。所以**缩仓 + 放宽止损 + 提高门槛 + 大振幅不追**，而不是硬扛或追。

### B. 周末区间模式（crypto 高抛低吸）
- **Asia/Shanghai 周六/周日**，仅 `crypto`（美股/ETF 周末不开；基本面不应用于它们）；非周末不生效。
- 周末 crypto 新开 **仓位 ×0.85**；RSI 极端做均值回归辅助：
  - RSI ≤ **32** → 偏多（高抛低吸）；RSI ≥ **68** → 偏空；
  - 若模型方向 **与回归方向一致** → conviction **+0.05**（允许/更有信心做回归）；若模型方向是**追极端方向**（超卖还追空 / 超买还追多）→ **该标的新开被 `weekend_reversion_chase` 拦**；不强制反着模型开新方向。
- 为什么：周末币安/欧易流动性薄、容易在区间高低端来回震荡；追突破易被扫，区间边缘回归（高抛低吸）更有优势；但只用 RSI 极端 + 仓位限制，不保证。

### C. 1h 放量后的回踩不破（后续拉升的辅助确认）
- 输入：每标的最近 1h 成交量 / 前 20 根均量（`volumeRatio`，engine 实算）；若快照没有量能历史则用 **1h 振幅/ATR** 代理（面板标“代理”，不冒充真实量比）。
- **放量**：量比 ≥ **1.8×**（或代理 1h 振幅/ATR ≥ **1.6×**）；
- **回踩不破**：放量阳线急拉后价格回踩 **0.15%–1.2%**、仍 **≥ EMA20 且 ≥ 1h 开盘/突破位**（多头）；放量阴线急跌后反抽 0.15%–1.2%、仍 **≤ EMA20 且 ≤ 1h 开盘**（空头）；
- 同向 → conviction **+0.05**；与模型方向相反 → **−0.05**；放量后回踩/反抽**未守住 → `volume_retest_failed` 拦该方向追单**（不追假突破）。
- 为什么：1h 放量说明有真实资金参与，回踩不破说明抛压/承接被消化，是趋势延续（后续拉升/下跌）的常见确认；只作为信心/追单过滤，不是新主信号。

### D. 可见性 / 拨盘
- 面板显示：当前 ET 时间/星期/是否在美股高波动窗口/阶段；周末窗口（Asia/Shanghai）状态；当前生效规则；**当前持仓+Top 信号逐标的**：RSI、1h 量比（或代理）、1h 振幅/ATR、周末回归状态、放量回踩状态、**本 tick 实际辅助动作**（放行/拦截 reason、信心±、止损放宽）。
- 19 个拨盘（风控 & 仓位限制拨盘 → 时段与形态辅助）：`usVolatileEnabled`、`usStartHour/Split/EndHour`、`usSizeMult`、`usThresholdAddPct`、`usStopWidenPct`、`usChaseGuardAtr`、`weekendModeEnabled`、`weekendSizeMult`、`weekendRsiLow/High`、`weekendBoostPct`、`volumeRetestEnabled`、`volumeSpikeMult`、`volumeProxyAtr`、`volumeRetestMinPct/MaxPct`、`volumeRetestBoostPct`；每项推荐值+说明+例子；保存 `/controls/apply` → `config.playbook`，下一 tick 热生效；`GET /controls` 返回。
- 兜底：会话停止/无新 tick 时 `/d01/api/playbook` 用最近快照+当前时间估算，面板明确标注“会话 stopped（loss）：以下按最近快照+当前时间估算；重新启动 run 后才实际作用于新开仓”，不会假装已生效；不自动重启/下单。
- 测试：新增 `tests/playbook.test.mjs` 4/4（ET 盘前/开盘后/退出窗口/周末 US 不生效；周末 crypto RSI 极端→方向/boost；放量回踩 hold/failed/代理/chase；引擎/API/UI 接线、19 拨盘）；全量 **709 tests / 707 pass / 2 fail**（唯一既有 Windows symlink；`fullmarket-paper-data` 因 Binance fapi 418 外部 IP banned，非本改；playbook 改动后全量已跑，随后仅加 `/playbook` 兜底端点/面板，定向 4/4 + 实际 UI 可见已验）；bundle up to date（1,187,391 chars 最终构建前 1,187,391? 见资产；最终 1.0.74 包含兜底 patch）。
- 限制/诚实：**这些是经验规则辅助，不是已验证的统计优势**；RSI 极端、放量回踩、时段统计都可能失效；未用本轮实盘做 A/B；美股窗口默认按你给的 07:30–11:30 ET 口径（若你要本地时区可在拨盘改起止——时区目前固定 ET；周末固定 Asia/Shanghai）；量能历史缺失用振幅代理并标明；辅助只影响新开；`profitLock`/风控/手动平仓独立；不保证盈利。

## 2. 当前真实状态（约 23:49 本地；非常重要）

- 安装运行 1.0.74：PID 43624、CDP 9295；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary；`maxHeatPct=15.5`、`maxPositions=6`、`positionMode=manual/0.30`、`profitLock` on 20/50。
- **live 会话已于 23:43:17 自动停止，原因 `loss`（本轮亏损达到 -2% 目标：baseline 5.98 → trough 5.86）**；`session.status=stopped`、`desired=stopped`、`stopReason=loss`；**6 个真实空单仍在（DOT1 / ETHFI1 / FARTCOIN3 / ICP0.2 / EIGEN24 / FLOKI100000）**；已停止的 run 不 tick、不会再开新仓或由 loop 管理（现有止损仍挂在交易所）；`/snapshot` 是停止前快照（ts 23:43:17；equity 5.86）。**这不是本次 1.0.74 导致；也不是我手动停止**；我没有自动重启（真实资金，需你决定）。
- 因会话 stopped：1.0.74 的 playbook 当前只是**估算显示**（面板明确标“会话 stopped（loss）… 重新启动 run 后才实际作用于新开仓”）；当前时间 23:48 本地 = Fri 10:48 ET → 美股窗口“开盘后生效”估算；周末未激活；放量回踩用代理（旧快照无量比）；**尚未真正作用于任何新开**。要启用：你在量化运行台点启动（真实资金；注意 6 个现有仓+已亏损约 2%）；启动后下一 tick 起按当前拨盘生效。
- 账本修复保留（1.0.72）：`/snapshot` 200、paper equity 5.99；FLOKI/EIGEN 是 live loop 行为；`trades=1/opens=6/partial=3`；未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变。

## 3. 资产 / 测试

（最终 1.0.74 构建，含 `/playbook` 兜底）exe **116,127,575** / SHA-256 `070AA4EFC41CA79C8B5C64FE430562FB3194F1B61C62A67E728950821584EF96`；blockmap 121,861 / `11EE58A5CFDB1487FCCFE3BB2650C7C7F7A48650A23AC0F5D07A7B47DD6401C2`；latest.yml 356 / `AFC3005F8E466FE1FE7C7BAB3EF6064230C6A7677864F09D04A25DFBBA310F72`；sha512 `ykUEhzGr12t9WkJD7YrQrHmfcKwzbEz7V0pn/1sFTw5sDrHOJIolfZw/k7c6ctTtvSa9S/JvEz6gM1GsTjXQdQ==`；releaseDate `2026-12-18T15:47:34.219Z`；桌面/下载 1.0.74；1.0.73 及更早保留；1.0.64 撤回。
**测试**：`playbook` 4/4；全量 709/707/2（旧 symlink + Binance 418 外部）；最终兜底 patch 后定向 `playbook`/`risk-controls` 已过、实际 UI 可见已验；bundle 1,187,391 chars。
**截图**：`docs/demo/49-playbook-panel.png`（会话 stopped 的估算显示 + 窗口/规则/perSymbol 表）。
