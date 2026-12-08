# 架构说明 · D-01 Suite

两个插件都遵循 DeepSeek Harness（DSH）的「bundle + client」结构：Host 侧注册只读 HTTP 路由，Client 侧在 Web GUI 里挂一个侧栏面板。没有构建步骤，源码即产物。

## 1. 在 DSH 里的落位

```
DSH Web GUI
├── 侧栏 slot: sidebar.panellist
│   ├── 「D-01 行情」  @local/market-radar   路由前缀 /market-radar/api/*
│   └── 「D-01 量化」  @local/d01-quant     路由前缀 /d01/api/*
└── 主区按 key 复用同一面板实例
```

- `cordis.patch.yml` 只负责把插件插进 profile：

  ```yaml
  - insert:
      - id: d01-quant
        name: '@local/d01-quant'
        config: {}
  ```

- `package.json` 的 `dsh.client` 声明运行时注入的客户端依赖（`dsh-client-locale`、`dsh-client-ui-layout`、`dsh-client-ui-sidebar`），`platform: "web"`、`immediately: true`。
- 客户端入口由模块加载器载入：`client.js` 末尾调用 `window.__ModuleLoader__.load({ id, factory })`，`factory` 里 `ctx.layout.selectPanel(id)` 决定切到哪个面板。
- 面板实例按 key 复用：`sidebar.panellist` 里点一次即挂载，之后切换只做显示/隐藏，所以面板的轮询是「全局单例」，不会因为切页签翻倍。

## 2. 数据流

```
交易所 / 行情源 (HTTP)
        │
        ▼
   net.js  ── 直连优先，失败后按域名走本地代理（CONNECT + tls.connect）
        │
        ▼
 Host 侧 index.js / equity.js / macro.js / quant/*
        │   cached(key, ttlMs, loader)  ← 模块级缓存，热重载会重置
        ▼
 ctx.webServer.register({ kind: 'exact', path, auth: 'anonymous' })
        │
        ▼
 Client 侧 client.js ── fetch 同源 → setState → 纯 SVG/HTML 渲染
```

### 为什么不用 `@Remote` + typert

DSH 的 `@Remote` 会生成类型化 RPC，但需要构建期代码生成；这两个插件的调用面很小（十几个只读端点），因此直接用 `ctx.webServer.register` 注册**匿名只读**路由，客户端 `fetch` 同源地址。代价是失去类型约束，收益是零构建、可直接改源码热重载。

所有端点都只读，唯一的写操作走 `POST` 且只写本机配置文件（`quant/state/config.json`）。

## 3. Host 侧要点

### 3.1 缓存

`index.js` 里 `cached(key, ttlMs, loader)` 是进程内 Map：同一 key 在 TTL 内复用，并发请求共享在途 Promise，失败不写缓存。TTL 清单见 [DATA-SOURCES.md](./DATA-SOURCES.md#缓存策略)。

### 3.2 端点

统一封装：

```js
const endpoint = (suffix, load, method = 'GET') =>
  ctx.webServer.register({ kind: 'exact', path: `${BASE}/${suffix}`, auth: 'anonymous' })
```

- 成功：`200` + JSON。
- 失败：`502` + `{ "error": "..." }`，错误信息保留上游状态码与响应片段，方便在面板上显示可读的原因。
- 非 `GET` 的路由（目前只有 `POST /market-radar/api/update/apply`）自己校验 `req.method`，不匹配回 `405`。

### 3.2.1 版本与自更新（`update.js` + `update/apply`）

面板右上角的版本徽标来自 `GET /market-radar/api/update`：它读三处事实 —— 随包的 `package.json`（本机安装版本）、
`api.github.com/.../commits/master`（最新提交）、该提交的 `package.json`（发布版本，jsDelivr 优先、
raw.githubusercontent 兜底）。三者都是 5 分钟缓存，检查失败时返回 `error` 而不是抛错，徽标退回只显示版本号。

`POST /market-radar/api/update/apply` 把重装交给运行中的插件管理器：

```js
const manager = ctx.get('pluginManager')          // 可选服务，缺失时直接说明无法自动更新
await manager.updateBundle('d01-suite', latest, { spec: `git+${REPO}.git#${commit}` })
```

两条硬约束来自插件管理器本身：目标版本必须**严格大于**已安装版本；Git 安装的更新必须给一个
**钉到完整 commit 的 Git spec**，且其仓库目录要和已装副本一致。因此 spec 由「最新提交 sha」拼出，而不是
「latest 标签」。

重装会 dispose 这个插件，所以请求不能等着结果：`apply` 立刻返回 `{ ok, started, from, to, commit }`，
把 `updateBundle` 的 promise 放到后台，结果写进模块级 `lastUpdate`（下一次载入本模块时通过 `/update` 读回）。
前端拿到 `started` 后每 3 秒轮询 `/update`，看到 `current` 变化即判定成功，看到 `last.state === 'failed'` 即报错。

`link:` / `path:` 这类本地目录安装标记为 `install.reason = 'local-install'`、`updatable = false`：
改文件比重新下载快，面板只显示版本、不给更新按钮。

### 3.3 net.js：直连优先的代理层

Node 的 `fetch` 不读系统代理，而这台机器上 `www.okx.com`、`fapi.binance.com` 需要代理。`net.js` 的做法：

1. 先直连，成功即返回（多数源如 `data-api.binance.vision`、`coinlore`、`api.llama.fi`、东财、新浪都直连可用）。
2. 直连失败后，按 `MARKET_RADAR_PROXY` → `HTTPS_PROXY` → `ALL_PROXY` → `127.0.0.1:7897 / 7890 / 10809` 的顺序找代理，手写 `CONNECT` 隧道 + `tls.connect`，不引第三方依赖。
3. 直连失败的主机会被记住 5 分钟，期间直接走代理，避免每次请求都先等一次超时。

`requestRaw(url)` 返回 `{ status, text, via }` 且**不抛异常**——交易所的错误码（如 OKX `50105`）只出现在 body 里，如果按 HTTP 状态码抛错就会丢掉最有用的信息。

## 4. Client 侧要点

- 全部组件用 `React.createElement` 手写（无 JSX、无打包），图表是手绘 SVG：`LineChart`（权益曲线、综合指数）、`Sparkline`、K 线蜡烛图、板块热力块。
- 中文/英文双字典（`locale/zh.json`、`locale/en.json` + `client.js` 内联兜底），键是扁平字符串，嵌套取值需要先 `flattenKeys()`。
- 面板自身保持「一屏可读」：所有数字都带单位与口径说明（如「已剔除稳定币 / 封装币 / 杠杆 ETF」），避免看着像真但说不清来源。

## 5. 量化的运行时

### 5.1 tick 与状态机

```
        ┌──────── start ────────┐
        ▼                       │
   [running] ── stop ──► [stopped] ── start ──► [running]
        │
        ├── 触达止盈 / 止损
        ├── 周期结束（hours）
        └── 笔数上限（maxTrades）
                 │
                 ▼
        写复盘（review）→ 归档（archive）
```

每次 tick（默认 60s，面板显示「本轮耗时 N ms」）：

0. **tick 是串行的**：`engine.snapshot({tick:true})` 把工作排进一条 Promise 队列（`tickChain`），面板轮询与插件自己的 60s 循环永远不会叠加执行；1.5 秒内的重复请求直接复用上一次结果。这条约束是必须的——两个并发 tick 会各自读同一份 `paper.json` / `session.json` 再写回去，后写的把先写的覆盖掉（曾表现为平仓计数器被反复冲回 0、同一笔平仓记两条流水）。

1. `bars.js` 取多周期 K 线（15m/1h/4h/1d）。
2. `regime.js` 把每个标的分类成五种阶段（上升趋势 / 下降趋势 / 区间震荡 / 收敛 / 反转）。
3. `strategies.js` 的七套规则各打分，按阶段权重加权合成 `net`；`|net| ≥ 门槛` 才给方向。门槛：加密/美股 `0.24`、A 股 `0.18`（0.18 在 BTC 上是负期望，实测 PF 0.89）。
4. `paper.js` 按 1%/笔风险、1.5x 杠杆、最多 6 仓记账；每 tick 顺带跑保本与移动止损（`exitPolicy.trail`）。
5. `risk.js` 做组合级风控（负向事件、回撤阈值、下跌速度）：**单项越线只冻结开新仓**（`FREEZE_MS` = 45 分钟），两个及以上不同触发器同时越线才停机。
6. `execution.js` 把每一步写进流水（`logEvent`），镜像到 `archive.js`。
7. `engine.js` 在真钱模式下再调 `venue.js` / `venue-okx.js` 下市价单。

### 5.1.1 风险动作的三种粒度

`risk.js` 的 `reaction()` 把「评估结论」翻译成动作，判定只看**不同触发器的个数**（`level` 由它推导）：

| 情况 | 负向动作 `stop` 时 | 正向动作 `stop` 时 |
| --- | --- | --- |
| 单个触发器越线（`level: low`） | `freeze`：停止开新仓 45 分钟，持仓按自身止损/目标走 | `lock`：锁住一半浮盈（平半仓） |
| 两个及以上（`medium` / `high`） | `stop`：结束本轮并写复盘 | `stop`：落袋结束本轮 |

这条规则的意图是：**单项信号噪声大，多项同时出现才代表状态变了**。以前单项即停，于是「我没设边界它自己停了」；现在单项只在面板上留一条 `risk/freeze` 流水，不打断一轮。

### 5.2 纸面盘与实盘的边界

- 引擎**始终**先在 `paper.js` 记账，`mirrorOrder()` 只在 `venueInfo().live === true` 时才向交易所发单——`live` 要求 `mode === 'live'` **且** 密钥齐全 **且** 该通道测试通过。
- 纸面盘用 100,000 U 的虚拟权益定仓，与真实账户余额无关。因此 `mirrorOrder` 有名义额守卫：单笔超过 `trading.maxNotionalUsd`（默认 500 U）直接拒单并写 `status: 'rejected'`，不会静默截断（截断会悄悄改变策略语义）。平仓单（`reduceOnly`）不受此限。
- 实盘建议把「本金」改成「跟实盘权益」，否则仓位与真实余额不匹配。
- 流水里每条开/平仓都带 `venue`，取值是 `paper` 或真实通道名（`okx` / `binance`）。

### 5.3 OKX 适配器

OKX 永续以**张**计价，一张 = `ctVal` 个基础币（BTC 0.01、NVDA 1）。引擎内部单位是基础币，`venue-okx.js` 负责折算：

```js
const raw = Number(baseQty) / spec.ctVal
const lots = floorTo(raw, spec.lotSz)
if (!(lots >= spec.minSz)) return { ok: false, error: `size below OKX minimum for ${instIdOf(key)}` }
```

错误码翻译成中文提示（`ERROR_HINTS`），并处理最容易踩的两个坑：

- `50105` passphrase 不正确 —— 大小写与**结尾符号**都算在内。
- `50101` API Key 与当前环境不匹配 —— 实盘 key 不能带 `x-simulated-trading: 1`。测试连通时遇到该码会自动用相反环境重试一次，成功则把正确环境写回配置并在面板上提示。

### 5.4 教练（`coach.js`）：有边界的自我调参

启动前的一次性调用，输入是**可算预算的摘要**，输出是**白名单里的参数**：

```
listSessions(8) ─┐
archivedSession  ├─► digest()  ──► DeepSeek (json_object) ──► sanitize() ──► <archive>/coach/<ts>.json
listNotes(12)  ──┘     │                                         │
                       └ chars ≤ 11000、超预算先丢最老的轮次        └ 只认白名单字段，越界丢弃
                                   再丢最老的笔记
```

- `digest()` 把成交按 `reason` / `regime` 聚合成「条数 · 净额 · 胜率」，笔记截断到 160 字；返回 `{text, chars, runs, notes, trades, trimmed, budget}`，面板把这份账目直接显示在弹层上，用户能判断模型看到的是什么。
- `sanitize()` 是硬边界：允许 `riskNegativeAction`（derisk / freeze / stop）、`exitPolicy.onStop`（keep / close）、`trail`（`beAtR 0.3–3`、`trailAtR 0.5–6`、`trailR 0.2–3`）、`maxTrades 2–400`、`weights 0–2`、`disable ≤ 8`、`journal ≤ 4`。仓位、杠杆、交易所设置的字段根本不在白名单里，模型写了也不会生效。
- `apply(id)` 是唯一会写配置的路径，必须由用户在弹层里点「应用并启动」；它同时把 `journal` 写成 `insight` 类笔记（标签 `AI复盘`），于是下一轮的 `digest()` 会带上模型自己上次的判断——这是「越用越像我」的闭环，而不是每次从零开始。
- 失败分级：没有 Key → 立即返回中文提示；请求超时/JSON 不合法 → 返回错误但仍带 `digest`，前端保留「直接启动」。

### 5.5 盘面大脑（`context.js` + `llm.js`）

```
tick(running) ── brainDue? ──► brainContext()  ──┐
                               equitySnapshot()  │ 钱 / 筹码 / 情绪 / 时局
                               cryptoSnapshot()  │ 账本 / 本轮进度 / 风险
                               macroSnapshot()   │ 最近三条笔记 + 上一次判断
                                                 ▼
                                        consult() ──► DeepSeek(json_object)
                                                 ▼
                                     sanitize()（白名单 + 限幅）
                                                 ▼
                    gateTweak → 门槛 ×(1±0.2) · trailBias → trail ×0.75–1.3
                    riskPosture=freeze → brainFrozenUntil = now + 20min
                                                 ▼
                                   audit() → <archive>/brain/<ts>.json
```

- **只在运行中调用**：`buildSnapshot()` 里先算 `running`，只有 `running && brainReady(config) && brainDue(llmState, config)` 才发请求；`brainDue()` = 距上次 ≥ `intervalMin` 且最近一小时调用数 < `maxCallsPerHour`（时间戳数组，不用计数器，重启也不会漂）。
- **输入分四块**（`context.js`）：`moneyOf()` 稳定币与总市值、`crowdOf()` 资金费率/OI/板块/综合指数 vs SPY、`weatherOf()` 指数与事件、`bookOf()` 账本与本轮进度；每块独立 `.catch(() => null)`，缺失写进 `brief.missing`，提示词里要求「missing 的块要降低把握」。指标（rsi/atr/funding）只出现在 `tapeOf()` 里，作为「别人在看什么」的证据。
- **输出白名单**（`llm.js` 的 `sanitize()`）：`stance ∈ {risk-on, neutral, risk-off}`、`conviction 0..1`、`gateTweak ±config.llm.gateRange`、`trailBias ∈ {tighten, keep, loosen}`、`riskPosture ∈ {normal, cautious, freeze}`、`adjust ≤ 4 个且 ±maxTweak`、`veto ≤ 4`、`watch ≤ 3`；权限位 `allowGate/allowFreeze/allowTrail` 为 false 时对应旋钮强制归零（不是忽略，而是显式写回中性值，方便审计）。
- **落地位置**：`evaluate()` 读 `overlay`（`llmState.last`）算 `threshold`；`paper.step()` 收 `scaleTrail(trail, trailBias)`；`brainFrozenUntil` 与风控的 `frozenUntil` 并列，快照里用 `frozenBy` 区分来源。
- **可手动触发**：`POST /d01/api/brain/ask` → `askBrainNow('manual')`，用最近一次快照的 instruments/stats/session/progress/risk 组简报，与定时调用共用同一份 `llmState`（所以每小时上限对它同样生效）。
- **审计**：每次成功调用写 `<archiveDir>/brain/<ts>.json`（含 `brief` 原文），只保留最近 200 份；`GET /d01/api/brain` 返回 `asked / callsLastHour / nextAt / last / error / frozenBy`，面板据此显示节奏与旋钮。



### 5.6 通知（`notify.js`）与极端模式

- `kindOf(reason)` 把纸面盘的 `stop` / `stop-breakeven` / `stop-trail` / `target` / `session-stop:*` 归到四类事件，只有被订阅的类才发。
- 发送是 fire-and-forget：`void notify(...).catch(() => null)`，**通知失败绝不影响交易**；同类事件用 `key` 在 `quietMs`（默认 90 s）内去重。
- 网关语义：企业微信 / Server 酱 / PushPlus 失败也回 HTTP 200，所以 `repliedOk()` 解析响应体，`errcode/code/status != 0` 判失败并把 `errmsg` 带回来。
- 极端模式落在三个地方：`session.extreme` 存进会话（可随归档回看）、`markEquity()` 只保留「时间到」这一条停止条件、`engine.js` 的风险 `stop` 降级为 `freeze`。开关本身只是 `config.mode.extreme`（默认值）+ 启动时的 `?extreme=1`（本次运行的覆盖），两者互不覆盖。

### 5.7 本金（`capital.js`）与默认参数（`defaults.js`）

- `capitalPlan()` 是唯一决定「本轮有多少钱」的地方，返回 `{source, equity, fraction, venue, note}`：`manual` 直接用手填数字；`venue` 读 OKX 权益（缓存 60 s）并按 `useFraction` 折算；读不到或不足 1 U 时 `source: 'manual-fallback'` 并带上原因 —— 任何情况下都不会返回一个凭空的 10 万 U。
- 账本本金跟着走：`paper.resetState(startEquity)` 会把 `startEquity` 写进账本，`summarise()` 的 `pnl/pnlPct/startEquity` 全部从账本读，因此改本金之后所有百分比仍然自洽。`/d01/api/start` 只在 `source === 'venue'` 且偏差 >2% 时重开账本，并记一条 `kind: 'capital'` 事件，避免静默改账。
- `historyDefaults()` 只做建议：取归档轮次中位数，排除极端/试跑样本，样本 <3 轮时 `suggested` 全为 `null`；写入走 `POST /defaults/apply` → `config.startGoals`，启动表单从 `config.startGoals` 初始化。
- 盘面大脑的 `capital` 与 `past` 两块都从这里取数，所以模型看到的本金、每笔风险、可承受回撤、最近几轮「计划 vs 实际」与面板完全同源，不存在第二套口径。

### 5.8 陈旧缓存（`market-radar/index.js`）

- 每个 GET 端点成功后写 `~/.dsh/d01-market-radar/cache/<suffix><query>.json`（`{at, value}`，字符集净化到 `[a-z0-9._-]`）。缓存名**必须**含查询串：`equity/klines?key=BTC` 与 `?key=NOPE` 是两个资源，共用一条会在失败时把 A 的数据当成 B 的返回。
- 失败路径只查这一条缓存，命中则回 200 并附 `stale: {at, ageMs, error}`，超过 6 小时视为没有；未命中才 502。客户端 `StaleNote` 统一渲染提示条，黄条不阻断内容。

### 5.9 回放口径（`backtest.js`）与导入器（`importer.js`）

**回放必须和实盘共用同一份规则来源**，否则数字没有意义。

- `runBacktest()`（`packages/d01-quant/index.js`）读 `loadConfig()`，把 `fees`、`exitPolicy.trail`、`strategies{disabled,weights}` 传给 `backtest.js`；`threshold` 仍按市场取 0.24 / 0.18，再乘大脑门槛因子。
- `backtest.js` 用与 `paper.js` 相同的移动止损公式（`beAtR` 保本、`trailAtR` 之后 `trailR` 跟随），用 K 线高低点更新 `peakR`，退出原因保留 `stop-breakeven` / `stop-trail` 以便区分「被扫」和「趋势走完」。
- 返回值里的 `applied` 是**这份报告的元数据**：门槛、步长、费用、移动止损参数、被关掉的规则、被调过的权重，面板直接渲染它，用户不必猜。
- 边界写在 `applied` 与文案里：单仓（`singlePosition: true`）、无资金费（`fundingAware: false`）、无大脑 overlay（`brainOverlay: false`）；A 股 T+1/涨跌停不建模。

**导入器与导出器共用一份 JSONL 结构**，`manifest.json` 带 `format: 'd01-suite-export'` 与 `version`，导入前先 `inspectBundle()` 校验，不认的目录直接拒绝而不是半合并。

- merge 语义逐类定义：sessions 按 `startedAt` 写文件；trades/equity/events 按行去重后追加；notes 按 `id`；brain 按 `at`；strategies 逐字节复制、同名不同内容改名 `-imported-<ts>.mjs`。
- `dryRun` 走同一条代码路径，只是不落盘 —— 面板的「检查目录」就是它，因此预览与真实导入不会有两套逻辑。

## 6. 关键不变量

1. **只读端点**：除配置写入外全部 `auth: 'anonymous'` + `GET`，面板崩溃不影响交易状态（状态全在磁盘上）。
2. **归档不影响交易**：`archive.js` 的所有写操作都包在 try/catch 里，注释写明 *archiving is best effort and must never block trading*。
3. **复盘必写**：任何一条停止路径（止盈、止损、周期、笔数上限、手动）都会生成 `review`，包含本轮盈亏、胜率、为什么停、下一轮建议。
4. **面板数字可复算**：归因结论由当日指标推到，不依赖模型；LLM 只做润色（可选、可关）。
5. **时间对齐**：综合指数按时间戳对齐后合成，避免把不同时间点的样本拼成假的 ±5% 波动。

## 7. 目录

```
d01-suite/
├── packages/
│   ├── market-radar/          D-01 行情
│   │   ├── index.js           Host：端点 + 缓存 + 沪深/币圈/合约/宏观
│   │   ├── equity.js          美股合约（Binance TRADIFI + 加密永续）
│   │   ├── macro.js           全球资金与事件定调
│   │   ├── net.js             直连优先的代理层
│   │   ├── client.js          面板（纯 SVG 图表）
│   │   └── locale/{zh,en}.json
│   └── d01-quant/             D-01 量化
│       ├── index.js           Host：端点 + 调度
│       ├── client.js          面板（运行台 / 历史库 / 设置）
│       ├── net.js
│       └── quant/
│           ├── engine.js      状态机、tick、镜像下单
│           ├── regime.js      五态分类
│           ├── strategies.js  七套规则
│           ├── indicators.js  MA/RSI/ATR/布林/通道
│           ├── chan.js        缠论结构（笔/中枢/买卖点）
│           ├── paper.js       纸面账本（含保本与移动止损）
│           ├── risk.js        组合风控（单项冻结 / 多项停机）
│           ├── session.js     单轮生命周期与复盘
│           ├── archive.js     历史归档
│           ├── notes.js       交易笔记（<归档>/notes/*.jsonl）
│           ├── export.js      导出（JSONL + CSV + Markdown）
│           ├── library.js     策略库读写（开关/权重/模板/校验）
│           ├── backtest.js    规则回测
│           ├── config.js      配置 + 密钥掩码保护
│           ├── execution.js   流水
│           ├── llm.js         可选的大模型复盘/决策
│           ├── venue.js       Binance USDT-M
│           ├── venue-okx.js   OKX 永续
│           └── user.js        用户自定义规则加载（目录热加载）
└── docs/
    └── STRATEGY-AUTHORING.md  自定义策略契约（也给 AI 看）
```

## 8. 已知边界

- 行情源都是公开接口，没有授权的 Level-2 数据；盘口只有一档快照。
- A 股只能看，不参与执行：没有 A 股券商通道，也没打算做。
- 单机单进程：状态在 `quant/state/`，多开两个实例会互相覆盖。
- 代理检测是「试一下」而不是读系统设置，所以首次请求可能慢 3–9 秒。

## 3.7 开发分支的执行与研究路径

DSH 会话鉴权与 Electron 专用窗口鉴权位于宿主层。两端共用同一执行模块。独立 SQLite 写事务串行化运行锁接管，原 runtime.lock 保留 PID 和心跳。第二实例可以读取主实例的快照。会话控制和设置写入返回 423。

每次交易决策携带行情来源、决策 ID、计划 ID 和配置版本指纹。组合 sizing 在每笔新提案前重估已有标记市值和浮盈亏。交易所意图先写订单账本，发送前复核账户、写入锁和会话，成交回放使用同一持仓账本的原子检查点。账户身份来源于场所、环境和 API 标识的散列。轮换凭据后的旧敞口需要人工核对。

历史研究在 worker 线程比较两个成交时钟。候选参数保存冻结时的父策略，验证使用生成后的独立窗口。私人研究文档单独保存于操作者指定的本地 SQLite。宿主只读取分类统计。六类记忆快照继续使用原有代际迁移器。
