# 全市场模型接入 D-01 · 阶段 1（provider 通用化 + 大池兼容）

状态：D-01 侧阶段 1 已完成（mock 单测，离线）。**未** build/install/重启 app/loop、未改默认 state/config、未 commit、未部署；YS 数据/模型/live loop 由另一任务负责。
范围：`engine='macro'` 的全市场接入（`quant/yuanxi/market.js`、`macro.js`、`engine.js`、`bars.js`、`packages/d01-quant/index.js`、`scripts/yuanshi-control.mjs`、`tests/yuanxi-*fullmarket*.test.mjs`）。

## 1. 契约（YS → D-01）

### 1.1 `deploy.json`

旧 4 币 deploy（无 `symbols`/`universe`）完全兼容：coverage 仍是 `BTC/ETH/SOL/BNB`。

新全市场 deploy 加可选字段（二选一，`symbols` 优先）：

```json
{
  "active": true,
  "version": "ys-macro-20261218-080000",
  "modelPath": "models/ys-macro-20261218-080000.pt",
  "profiles": ["4h", "8h", "12h", "24h"],
  "threshold": 0.2,
  "symbols": ["BTCUSDT", "ETHUSDT", "RKLBUSDT", "ORCLUSDT", "SOXLUSDT", "XAUUSDT"]
}
```

- 每项可为 `RKLBUSDT`（key）、`RKLB`（base）、`RKLB-USDT-SWAP`（OKX instId）或 `{key|symbol|base|instId}`；大小写不敏感、自动去重。
- 也接受 `deploy.universe`（数组、`{symbols:[...]}` 或按 key 的对象）。
- `deploy.symbols` 为空/全是非法值/缺失 → 回退 `MTF_SYMBOLS`（旧行为）。
- **covered = deploy.symbols ∩ 当前 D-01 配置池的 defs**；不在 D-01 池里的模型标的不会交易，也不出现在 `covered`/状态里。
- 因此要让全市场模型参与全部 172 个标的：① deploy 写入 172 个 key（或 base）；② D-01 `config.universe` 为这 172 个 key（`/config/save` 上限 300；`scripts/yuanshi-control.mjs start-paper` 现在也会从 deploy/全市场池取池子，见 §4）。
- 真实 172 池含单字符 base `OUSDT`（base `O`）：`normalizeBase` 本来就允许 1..24 位，`macro.js` 的 `TARGET_SYMBOL_RE` 与 `engine.js defOf` 也已统一为 `{1,24}`；否则 `OUSDT` 会被 `defs`/`macroTargets` 丢掉（171 缺口，control 下落到非 covered/经典）。`OUSDT` 的 `predictionId=macro_<tf>_<slot>_O`，forecast 行按 `normalizeBase` 映射到 `O`。

### 1.2 `live/forecasts.jsonl`

行格式沿用旧契约，仅 `symbol` 扩展为任意 OKX 标的（按 base 映射）：

- `symbol` 可写 `RKLBUSDT`、`RKLB` 或 `RKLB-USDT-SWAP`；`row.base`/`row.key` 在 `symbol` 缺失时也可识别。
- 只接受 `source==='live'`；`profile` 命中 `${timeframe}|${horizonBars}` 或 `${timeframe}`；`entryMs === slot - 1`（保持旧约定，**OKX 数据源若改成别的边界约定需与 D-01 同步改**）；`version/modelVersion === deploy.version`；`now >= ts`；`now < validUntilMs + graceMs`；`highConf===true` 且 `confidence >= deploy.threshold` 且 `prob` 有限、`direction ∈ {long,short}`。
- 每个 base 取“最新 `ts` 的合格行”，同 ts 取更高 confidence；不合格原因按旧优先级归为 `low_confidence` / `awaiting_live` / `expired` / `version_mismatch` / `no_forecast`。
- `predictionId = macro_${tf}_${slot}_${BASE}`（旧 4 币逐字节不变；targets 按 base 去重，保证唯一）。
- 阈值、版本、槽位、高置信、过期/宽限、size/conviction/modelNet 公式均未改。
- 文件变大后可考虑轮转（`loadForecastRows` 目前整文件读取并按 mtime+size 缓存；172 标的 × 7 天约数万行，见 §6）。

### 1.3 行为矩阵

| 情形 | D-01 行为 |
|---|---|
| covered + 合格模型信号（primary） | 模型方向/size 生效；经典 `combine` 分数被覆盖（`engine='yuanxi'`） |
| covered + 无合格信号（stale/lowConf/expired/version/awaiting/no row） | 不新开仓；`stalePolicy='flatten'` 时平已有仓（`model-unavailable`）；`hold` 时保留；经典不接管 |
| 非 covered | 经典 D-01 combiner 照常（`engine='classic'`），`yuanxi` 信息为 null，`modelUpdatePolicy` 放行 |
| covered + 模型信号有效 + 非 covered 经典信号 | 同一 tick 共存（各走各的） |
| `autoFallback=true` 且**全部** covered 无信号（signals=0） | 旧回退语义保留：`rules` 接管全部（enabled=false, covered 空）；`flat` 保持 covered 由 stalePolicy 管。全市场运行若要求“模型永远不让位经典”，请设 `autoFallback=false`（旧 4 币同样适用）。**仅未配置 `yuanxi.control.mode` 时**；配置协同控制模式后 provider 自动按 `autoFallback=false` 处理（否则 `model_only` 等无法在零信号时保留 covered），见 `CONTROL-MODES.md` §3.3 |
| `engine=rules` / `yuanxi` / `mtf` / `ys` | 不变；全市场覆盖只接在 `engine=macro` |

## 2. 审计：原“只 4 币 / 只 20 品种 / 硬编码 universe”点

| 位置（阶段 1 后行号） | 原问题 | 处理 |
|---|---|---|
| `quant/yuanxi/macro.js:42` `LEGACY_MACRO_BASES`（原 `MACRO_BASE`） | 写死 4 币 | 仅作旧 deploy 回退 |
| `quant/yuanxi/macro.js:154` `macroTargets`（原 L131-145） | 用 `MTF_SYMBOLS` 过滤 | 读 `deploy.symbols/universe` ∩ defs；按 base 去重 |
| `quant/yuanxi/macro.js:207/265` `evaluateMacro`（原 L221/230） | `MACRO_BASE.includes(base)` + `targets.find` | `targetByBase` Map；支持 base/key/instId 行 |
| `quant/yuanxi/macro.js:313` predictionId | 只按 base（等价 4 币） | 保持格式；targets 按 base 去重保证唯一 |
| `quant/yuanxi/macro.js:671` `macroStatusView` / `prepareMacro` | 注释/语义写死 4 币 | 随 targets 全量；`coverage.keys/covered/forecasts` 全量 |
| `quant/engine.js:64` `UNIVERSE` | 22 条 curated | 追加内嵌全市场样例（RKLB/ORCL/CRCL/HOOD/SOXL/SOXS/SNDK/SKHYNIX/ANTHROPIC/XAU/XAG/CL 等）；原 22 条顺序/字段不变 |
| `quant/engine.js:104` `defOf` | 任意 `*USDT` 一律 crypto/perp | `classifyBase`（universe.json → 内嵌表）；未知 `*USDT` 仍 crypto/perp（旧行为） |
| `quant/engine.js:139/1291` `library` | 只来自 `UNIVERSE` | 合并 `fullmarket-data/universe.json` 全量（curated 优先、去重）；UI 量化池直接多出 172 标的可勾选 |
| `quant/engine.js:200` `derivatives()` | 只抓 BTC/ETH 的 funding/OI/ratio（7 个请求） | 保留（不随池增长；其余标的 extras 为 null；不阻断） |
| `quant/engine.js:622` `buildSnapshot` / `261` `evaluate` | 每 tick 全量 `Promise.allSettled(evaluate)` 无并发上限；每标的 2 次 bars | 阶段 1 不改；风险与下一阶段方案见 §6 |
| `quant/index.js:224` `runBacktest`、`1281` `backtest/compare` | `UNIVERSE.find` 固定池 | 改 `defOf(key)`（任意 `*USDT`/A 股） |
| `quant/index.js:1076/1086` `venue/apply`、`1177` 会话启动 | `UNIVERSE.find(kind==='perp')` 会漏新 stock/etf/commodity | 改 `defOf` 过滤（非 cn/index 全部永续） |
| `quant/index.js:1259/1261` `research/replay` | 只允许 curated perp | 改 `defOf`；A 股/指数给出明确错误 |
| `quant/index.js:920` 原 `slice(0,40)` | 量化池保存截断 40 | `normalizeUniverseKeys`，`MAX_UNIVERSE_KEYS=300` |
| `quant/config.js` `DEFAULT_UNIVERSE`(19) / `saveConfig` | 无上限；默认池仍 19 | 不截断（脚本/直接 saveConfig 可写 172）；默认池不动（旧行为） |
| `quant/bars.js:87` `CRYPTO_BASES`(20)/`US_EQUITY` 映射、`243` `perpBars` | 仅 okx live 才走 OKX；paper 下 OKX-only 标的失败/降级日线；新山寨被误当美股 | 见 §5：全市场标的增加 OKX SWAP fallback；`qualityOf` 识别 OKX cache |
| `scripts/yuanshi-control.mjs:258` `parseSymbols`、`441-455` 池解析、`579` macro 分支 | `--symbols` 只允许 4 币；无 `--symbols` 时 macro 强制写回 4 币 | 见 §4：任意 base/key/instId；deploy/全市场池优先；旧 4 币 deploy 无 symbols 保持旧行为 |
| `packages/d01-quant/client.js:2275-2290, 2668-2701` 量化池 | 来自 snapshot.library + config.universe；无 40 限制 | 无需改：library 变全量后现有 UI 可显示/勾选/保存；输入框 `addSymbol` 已接受 `[A-Z0-9]{2,20}` |
| `packages/cockpit/client.js:3981` macro forecast 表 | `forecasts.map` 全量渲染，172 行无分页/虚拟化 | **未改（写范围外）**；见 §7 |
| `quant/yuanxi/provider.js:210` `yuanxiTargets`、`mtf.js:105`、`protocol.YUANXI_BASES` | 仍 4 币 | **未改**：只影响 engine=yuanshi/mtf/ys；全市场走 `engine=macro` |
| `scripts/yuanshi-macro-train.mjs` deploy 写入 | 目前 deploy 不带 `symbols`（YS 侧） | 由 YS service-dev 任务补；D-01 已兼容缺失回退 |

## 3. 全市场分类与 universe.json

`packages/d01-quant/quant/yuanxi/market.js`（只读、无写）：

- OKX `kind` → D-01：`crypto→{market:'crypto',kind:'perp'}`、`stock→{market:'us',kind:'stock'}`、`etf→{market:'us',kind:'etf'}`、`commodity→{market:'commodity',kind:'commodity'}`。
- 数据源：`fullmarket-data/universe.json`（schema `fullmarket.universe.v1`；接受 `symbols|universe|assets|items|instruments|rows` 数组，裸数组亦可；元素可为字符串、`{key,base,kind}`、`{instId,kind}`）。按 base 建 Map，mtime+size 缓存；坏文件/半写文件自动跳过并回退内嵌样例，不抛错。
- 查找顺序：`D01_FULLMARKET_UNIVERSE`（文件）或 `D01_FULLMARKET_DIR`（目录）**只要设置了就只读它**；否则 `<stateDir>/fullmarket/universe.json` → `<stateDir>/yuanxi/fullmarket/universe.json` → `<repo>/../../fullmarket-data/universe.json`（当前 `C:\deepseek-harness\fullmarket-data\universe.json`）。
  - collector 若写到别处：设 `D01_FULLMARKET_UNIVERSE=C:\...\universe.json`，或把文件放到上述 stateDir 路径。
  - **若 collector 在另一台/另一目录且不想设 env**：需要给 app 进程设 env（安装版要注意），否则 D-01 只能读到内嵌样例。
- 内嵌样例（`FULLMARKET_SAMPLE`）覆盖用户点名的：RKLB/ORCL/CRCL/HOOD/SNDK/SKHYNIX/ANTHROPIC/SOXL/SOXS/XAU/XAG/CL（另加 SOXX/SMH/XPT/XPD/NG/BZ/XCU）。`STOCK_BASES`/`ETF_BASES`/`COMMODITY_BASES` 用于 universe.json 缺失时对未点名的常见美股/ETF/商品分类；**未知 `*USDT` 仍按 crypto/perp**（不把山寨误标成股票）。
- curated `UNIVERSE` 里已有条目（NVDA/TSLA/SPY/QQQ 等）保持旧 `market/kind`（us/perp），避免改变既有 UI/策略语义；新全市场标的用细分类。
- `defOf`：curated → 动态/静态分类 → 未知 `*USDT` 旧默认 → A 股 → null。
- `libraryDefinitions()` = curated `UNIVERSE` + `fullmarketDefs()`（universe.json 全量 + 样例），去重、curated 优先。

## 4. start-paper 控制脚本（`scripts/yuanshi-control.mjs`）

`parseSymbols` 接受 base/key/instId（`RKLB`/`RKLBUSDT`/`RKLB-USDT-SWAP`→`RKLB`）；`resolveStartPaperUniverse`（`market.js`，纯函数）决定写回 `config.universe`：

1. 显式 `--symbols`：任意 OKX base → `<BASE>USDT`（`RKLB,ORCL,SOXL,XAU` 等；含旧 4 币），不再 `--symbols 只支持 BTC/ETH/SOL/BNB`。
2. 非 macro 引擎（yuanshi/mtf/ys/rules）且无 `--symbols`：仍写旧 4 币池（模型只覆盖 4 币；`--symbols` 显式给 RKLB 也接受，但 MTF/Unified 训练服务仍只支持 4 币，训练会由服务端报错）。
3. macro 且无 `--symbols`：
   - `deploy.json` 有 `symbols|universe` → 写该列表（全市场 deploy）；
   - 否则当前 `config.universe` 已含“明确全市场” base（RKLB/ORCL/SOXL/XAU…等样例 base，或 universe.json 里非 curated 的 base）→ 保留该池，**不写回 4 币**；默认 19 池里的 SPY/QQQ/NVDA 等不算全市场（否则旧 4 币 deploy 会被误判成全市场）；
   - 否则 collector `universe.json` 存在 → 写其全量；
   - 否则（旧 4 币 deploy 且无全市场迹象）→ 仍写 BTC/ETH/SOL/BNB（旧行为）。
4. `runner.json` / 最终 JSON 带 `universe`、`universeSource`（`explicit|macro-deploy|config-fullmarket|fullmarket|legacy-mtf`），日志可见。

未改 `scripts/start-yuanshi-paper.ps1/.sh`：它们对 macro 已透传 `-Symbols`，无需改。生产实盘/loop 未被本任务启动或重启。

## 5. bars.js 数据源（全市场）

- `perpBars`：`venue=okx 且 live` 时保持原 OKX 优先；FAPI 失败后，若 symbol 属于全市场（`isFullmarketSymbol`：universe.json/内嵌表/常见 ETF/商品/股票），**先尝试 OKX SWAP `candles`**，再走旧的 现货镜像 → 腾讯美股日线 → 抛错。这样 paper/非 live 下的 RKLB/SOXL/SKHYNIX/ANTHROPIC/XAU 等 OKX-only 合约能拿到真实小时线，而不是缺符号或降级日线；新 crypto 山寨不再先被误当美股。
- `qualityOf` 同时识别 `q.bars.perp.<SYMBOL>.` 与 `q.bars.okx.v3.<SYMBOL>.` 前缀的 cached/degraded 状态。
- `hourlyFlow` 对 OKX 行（无 buy/quote 明细）返回 null（与旧 OKX live 一致）；`CRYPTO_BASES` 仍用于“不是 crypto 才走腾讯日线”的最后兜底（未改）。
- **未验证真实网络**：本次单测不联网；OKX 限频/代理可用性需在下一阶段联调时实测。若 OKX 失败且非 CRYPTO_BASES，仍会走腾讯日线（旧降级路径，`qualityOf` 标 degraded）。

## 6. 性能风险与下一阶段建议（不夸大）

现状（阶段 1 未改 tick 评估路径）：

- provider 本身很便宜：`prepareMacro` 读缓存后的 `forecasts.jsonl`（mtime+size 相同不重读/重解析）+ O(rows+targets) 扫描；测试里 172 targets + 172 rows 的 `prepare+status` 合计 ~20ms（离线、缓存后）。**不是**瓶颈。
- 引擎每 tick：`buildSnapshot` → `Promise.allSettled(defs.map(evaluate))`（`engine.js:622`）；每个 `evaluate` 走 `barsFor`（`engine.js:238`）→ 2 次 `perpBars`（1h `FAST_LIMIT=300`、1d `SLOW_LIMIT=150`，`engine.js:154-155`）→ `featureSet` → `describeRegime` →（仅 cn）`chanAnalyze` → `combine`（经典策略）→ `composeEntryDecision` → `barEvidence`/`sparkline`/`hourlyFlow`。
- 172 标的 ≈ **344 次 bars 请求/刷新周期**（OKX 路径每标的 fast 1 次最多 300 根、slow 1 次 150 根；paper 下 FAPI/现货/OKX fallback 可能更多）；`cached` TTL 60s，macro runner 每 20s tick（`yuanshi-paper-runner.mjs:42`）→ 约每 3 个 tick 全量刷新一次。`Promise.allSettled` 无并发上限 → 首次/刷新时会瞬间并发 344 个请求。OKX 公共 `candles` 限频按官方约 40 req/2s（以实测/官方为准）→ 429/超时风险高，失败的标的走 stale 缓存或进 `failures`。
- CPU/内存：`evaluate` 的 JS 计算（特征/regime/combine）单标的毫秒级，172 个本身通常不是主要问题（未在 172 上做 patch 级 profile，不夸大）；但 `correlations(instruments)` 是 O(n²)（`risk.js:247`，约 1.5 万对 × ≤50 收益点）随池增长；`library`/`instruments`/`forecasts` 响应体 ~172 行；`derivatives()` 固定 7 个请求不随池增长。
- UI 轮询：`index.js:700-708` 非 `tick=1` 返回 `lastGood` 快照，不会因 UI 轮询触发全量评估；`tick=1`（runner、手动）才重建。
- 新模型 `forecast` 本身已带 `price`、`prob`、`direction`；`modelPlan`（`yuanxi/protocol.js:430`）**只用 forecast up/down + 当前 price**，不用 ATR；`paper.js` 不使用 update.atr（仅 `engine.js:693` 透传/显示；`modelUpdatePolicy` 只用 `info`/`signal.engine`/direction）。所以 covered 的有效模型信号原则上不需要 1d/regime/chan/classic combine。

下一阶段（lead 另派）建议，按收益/风险排序：

1. **covered 快速路径**：在 `buildSnapshot` 拿到 `yuanxi` 后，对 `yx.enabled && yx.mode==='primary' && yx.covered.has(def.key) && yx.signals.has(def.key)` 的标的，新增 `evaluateModelCovered(def, yx, ...)`（或在 `evaluate` 加选项）：
   - 只取 1h bars（足够 `featureSet` 的 price/atr/lastBar/high/low 与 `hourlyReturns` 供 `correlations`）；跳过 1d `perpBars`、`describeRegime`（或轻量 regime）、`matchStrategy`、`combine`、`chan`；
   - 用 `composeEntryDecision({def, combined:{net:0,direction:'flat',contributions:[],weightedTotal:0,weightTotal:0,affinity:0}, threshold, overlay, marketSession, yx, features, planTuning})` 直接走 primary 分支得到 `plan/modelPlan`、`signal`、`yuanxi` 信息；`hourlyReturns`/`lastBar`/`price`/`evidence`/`dataQuality` 仍按现有字段输出，`tradePlan`/`identifyPlan` 与 `paper.step` 继续复用；`atr` 可由 1h bars 计算（用于展示；`paper.step` 不依赖）。
   - 非 covered 或 covered 无有效信号：继续现有 `evaluate` 经典路径（covered stale 仍需 `modelUpdatePolicy` 的 info，但不需要经典打分）。
   - 风险：`gateFor` 用 item.key/label/regime；`correlations` 用 `hourlyReturns`；`evaluateHolding` 用 positions 而非 item——落地时要保这些字段形状；先加 mock bars 的 dry-run 测试对比新旧 `evaluate` 输出。
   - **可复用函数/依赖清单**（按当前代码）：
     - `barsFor(def)`（`engine.js:238`）→ 改为 covered 只 `bars.perpBars(def.symbol, '1h', FAST_LIMIT)`（或 60–100 根足够 `featureSet`）；`bars.perpBars`/`bars.qualityOf`/`barEvidence`/`usableMark` 原样复用（`usableMark` 要求 `dataQuality==='live'`、`evidence.barStart` 距今 <2h、`evidence.source ∈ {binance-perp, okx-swap}`；OKX fallback 的 `source='okx-swap'` 已满足，`qualityOf` 已识别 OKX cache 前缀）。
     - `featureSet(fast)`（`indicators.js`）→ `price`/`atr`/`atrPct`/`rsi`/`adx`/`ema20/50`/`ret6/24`/`atrPctile`/`widthPctile`；`lastBar`/`high`/`low` 直接取 `fast.at(-1)`；`hourlyReturns` 用 `fast.slice(-50,-1)` 同现有公式；`barEvidence` 同现有。
     - `describeRegime(fast, slow, {breadth:null}, def.key)`（`regime.js`）：仅 `regime.id` 用于 `gateFor`/展示/`pct24` 之外的 `matchStrategy`；快速路径可用轻量 `describeRegime(fast, fast, …)` 或保留 1d（但 1d 是第二个请求），**不需要** `matchStrategy`/`combine`。
     - `combine`（`strategies.js`）仅在非 covered 或 covered stale 的经典路径调用；covered 有有效模型信号时 `composeEntryDecision` 的 primary 分支直接忽略 `combined.net`（仅保留 `contributions` 尾部/展示），`modelPlan` 只用 forecast `up/down/direction` + `features.price`，`planFor` 只在经典分支用。
     - 下游消费（`buildSnapshot` 的 tick）：`item.signal.{direction,engine,conviction,contributions}`、`item.plan`、`item.price`、`item.lastBar.{high,low}`、`item.features.atr`、`item.regime.id`、`item.dataQuality`、`item.evidence`、`item.hourlyReturns`（`risk.correlations`）、`item.extras.fundingApr`、`item.yuanxi`、`item.{key,label,market,kind}`；`tradePlan=identifyPlan({...item})` 与 `paper.step(state, updates, …)` 仍走现有代码。`paper.js` 不读 `atr`（grep 确认），`gateFor` 只读 key/label/regime；`correlations` 的 O(n²) 依赖 `hourlyReturns`，保留它才不改风险模型。
     - `evaluate` 的返回形状/`latency`/`spark`/`chan`/`tape` 等展示字段若快速路径精简，需同步前端容错（`cockpit` 可能读 `features`/`regime`/`chan`）；最稳妥是返回相同字段（缺失字段给 null/[]），只省略计算。
2. **限流/错峰**：`bars.perpBars` 成功缓存目前 60s；1d 可提高 TTL（如 300s）避免每 tick 重复；`buildSnapshot` 的 evaluate 用 `mapLimit`（4–8 并发）或后台预取队列（50–55s 一轮错峰预热 1h bars），避免 344 并发；将 429/超时纳入 `staleSources` 可观测指标；`PERP` 抓取失败后不要每 tick 重试爆炸。
3. **模型文件**：`forecasts.jsonl` 每 4h 边界追加 172 行，7 天约 172×6×7≈7200 行（~2MB 级，非 300KB）；整文件 parse 在 mtime 变化时一次，可接受；若轮转/按 slot 分文件，`loadForecastRows` 需同步。
4. **UI**：cockpit 的 macro forecast 表全量渲染 172 行（`packages/cockpit/client.js:3981`），需分页/折叠/只展示高置信+stale 汇总；`snapshot` 的 `instruments` 172 条也要评估前端渲染；`library` 172 chips 可加搜索。均未改（cockpit 不在本任务写范围）。
5. **注意不要夸大**：provider 20ms 级；真正风险是 344 并发 bars I/O 与限频，其次是 O(n²) 相关矩阵和前端全量渲染。172 标的 CPU/内存未做真实压测，下一阶段用 mock bars 或离线录制的 bars 做 dry-run 再下结论。

## 7. 未做 / 已知限制

- 未改 `yuanxi/provider.js:yuanxiTargets`、`mtf.js`、`protocol.YUANXI_BASES`：`engine=yuanshi/mtf/ys` 仍只 4 币；全市场只走 `engine=macro`。
- 未改 `scripts/yuanshi-macro-train.mjs` / YS `live.py`：`deploy.symbols` 与全市场 forecast 行需 YS service-dev 落；当前真实 state 的旧 deploy 无 symbols → 仍回退 4 币（安全）。
- 只读观察（YS 工作树 WIP，非本任务改动）：`tools/yuanshi_macro/live.py` 已出现 `deploy.get("symbols") or DEFAULT_SYMBOLS`（`DEFAULT_SYMBOLS` 仍是 4 个 key）；forecast 行 `symbol` 来自 dataset 的 symbols（旧格式为 `BTCUSDT` 这类 key）。**全市场 dataset/loop 仍需 YS 完成，且 deploy 必须显式写 `symbols`——否则 YS live 侧和 D-01 都会回退 4 币**。D-01 侧按 key/base/instId 三种形式都兼容。
- D-01 仍从 `state/yuanxi/macro/deploy.json` 和 `state/yuanxi/macro/live/forecasts.jsonl` 读取（`macroPaths()`）；若 YS 全市场 loop 写到别的目录/文件名，需要同步 `macroPaths` 或加一个路径配置（本次未加）。
- ~~未改 `packages/cockpit/client.js`（UI 表格分页/汇总）与 `packages/d01-quant/client.js`…根 `client.js` bundle 未重建~~ → **阶段 2 已做，见 §9**。
- `fullmarket-data/universe.json` 在本任务执行时尚未生成（只有 `bars/`）；动态读取用 fixture 测试；缺失时内嵌样例兜底。上线前需确认实际路径/`D01_FULLMARKET_UNIVERSE`，以及 collector 文件 schema/原子写入。
- `derivatives()` 仍只 BTC/ETH（funding/OI/basis 策略对其余 168 标的无数据输入）；不是全市场接入阻断项，若需要全市场资金费率/OI 策略另行扩展。
- `world/session.js` 非 cn 一律按美股时段（commodity 也按美股时段阈值）；未细分商品 24/5 时段。
- `world/index.js:98-100` 把非 cn/crypto 的 market 归为“美股”分组（commodity 展示也落美股）；仅展示/世界分，不影响交易。MCP 工具只把 `BTCUSDT` 当默认 key（`mcp/tools.js:717`），不限制池。
- 真实网络/OKX 限频/代理、真实 YS 全市场 forecasts 未在本任务验证（离线 mock 单测）。
- 既有无关失败：`tests/import-export.test.mjs` symlink 在 Windows 无权限（环境）。~~`tests/yuanxi-ui.test.mjs` bundle --check stale~~ → **阶段 2 已重建根 bundle，该用例恢复通过，见 §9**。

## 8. 测试

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --test tests/yuanxi-macro-fullmarket.test.mjs tests/yuanxi-fullmarket-universe.test.mjs
& $node --test tests/yuanxi-macro-engine.test.mjs tests/yuanxi-macro-platform.test.mjs tests/yuanxi-scripts.test.mjs tests/config.test.mjs tests/p0-gate.test.mjs
```

新增测试：
- `tests/yuanxi-macro-fullmarket.test.mjs`：旧 4 币无 symbols 兼容（含空/非法 symbols 回退、`deploy.universe` 别名）；全市场 covered=deploy.symbols∩defs、按 base/key/instId 映射行；高置信/阈值/版本/槽位/过期/awaiting/lowConf/version_mismatch/no_forecast 逐标的原因；非 covered 仍经典（`composeEntryDecision` + `modelUpdatePolicy`，模型反向覆盖经典、covered stale 不开仓、非 covered 放行）；172 标的 covered/signals/唯一 predictionId/耗时上界。
- `tests/yuanxi-fullmarket-universe.test.mjs`：defOf 分类（RKLB/ORCL/CRCL/HOOD/SNDK/SKHYNIX/ANTHROPIC/SOXL/SOXS/XAU/XAG/CL 等 + 旧默认/A 股）；universe.json 动态分类/多 schema/library 合并/坏文件回退；config 保存 172 + 300 上限；`resolveStartPaperUniverse` 优先级与 control 接线。

## 9. 阶段 2（task-42）：并发限流 / 1d TTL / covered 快速路径 / 大池 UI / 根 bundle 同步

状态：已落地并用离线 mock 验证。**未** build/install/重启 app/loop、未 commit、未改默认 state/config；真实 172 标的网络联调留给 lead。
写范围：`quant/engine.js`、`quant/bars.js`、`quant/yuanxi/concurrency.js`（新增）、`quant/yuanxi/FULLMARKET.md`、`packages/cockpit/client.js`、`packages/d01-quant/client.js`、根 `client.js`（由 `scripts/bundle-client.mjs` 生成）、`tests/yuanxi-fast-path.test.mjs` / `yuanxi-pool-ui.test.mjs` / `yuanxi-ui.test.mjs`（追加新用例，未改旧断言）。

### 9.1 新增 env 开关（全部可选）

| env | 默认 | 范围 | 作用 |
|---|---|---|---|
| `D01_EVAL_CONCURRENCY` | `8` | 1..32 | `buildSnapshot` 中同时在飞的 `evaluate()` 任务数（`mapSettledLimit`，保序、allSettled 形状） |
| `D01_BARS_CONCURRENCY` | `6` | 1..32 | `bars.js` 全局出站 HTTP 并发上限（OKX/FAPI/现货/腾讯/Sina/东财/perpMeta 都走同一个 limiter；cache 命中/磁盘回读不占槽） |
| `D01_BARS_1D_TTL_SEC` | `300` | 60..3600 | 1d bars 的内存缓存 TTL；1h 等其它周期仍 60s（`cached` key 含 interval，互不影响） |
| `D01_BARS_RETRIES` | `1` | 0..3 | 每个网络请求的 transient 重试次数（5xx / timeout / network failed / proxy CONNECT / socket hang up / ECONNRESET / ETIMEDOUT / EAI_AGAIN）；**不重试 429/451/其它 4xx 与 JSON/格式错误** |
| `D01_MODEL_FAST_PATH` | `auto` | `auto`/`0`/`1` | covered 快速路径：`auto` = 仅 `covered.size > 4`（全市场）启用；`0/off/false` 关闭；`1/on/true` 强制（旧 4 币也走，测试用） |

### 9.2 bars：限流 / 1d TTL / 重试 / 全市场 paper 路由

- `bars.js`：`createLimiter` 包裹实际 `json()`/`emJson()`/OKX page 请求；`okxPerpBars` 的每页请求、FAPI/现货 `page`、腾讯 `json`、Sina `json`、东财 `emJson`、`perpMeta` 全部经 `limited()`；`withLastGood` 磁盘缓存/`cached` 命中不占槽。`retryTransient` 只重试 transient；东财内层自带的 3 次循环用 `retries: 0`，避免双层叠加。
- `ttlFor(interval)`：`1d` 用 `D01_BARS_1D_TTL_SEC`（300s），其它 60s；OKX 与 Binance 两条缓存都用 `ttl`。`cryptoBars`（现货研究）仍 60s（不属于 perp tick）。
- 全市场 paper 路由：`perpBars` 在 `venue=okx 且 live` 之外，对 **非 curated 全市场标的**（`!LEGACY_PAPER_BASES.has(base) && isFullmarketSymbol(symbol)`）也 OKX 优先；旧 4 币/旧 20 品种（`CRYPTO_BASES` ∪ `US_EQUITY` ∪ `SPCX/PLTR/AMD/MU`）保持 FAPI 优先原路径。OKX 失败仍走 FAPI→现货→腾讯日线原 fallback。
- 旧行为：`withLastGood` 磁盘缓存、`staleSources`、`qualityOf`、降级标记未改；旧 4 币/20 品种的抓取顺序与数据源不变（只多了并发门限/重试）。

### 9.3 covered 快速路径（`evaluate(..., { fastModel })`）

- 触发（`buildSnapshot`）：`yuanxi.enabled && mode==='primary'`、`engine==='macro'`（或 `status.engine`）、`D01_MODEL_FAST_PATH` 允许（auto 仅 covered.size>4）、`def` 在 `covered` 且非 cn/index。**旧 4 币默认 `auto` 不启用，保持完整 classic evaluate（逐字段不变）**；全市场（>4 covered）默认启用。
- 实现：`evaluate` 第 7 参数 `{ fastModel, loadBars? }`（`loadBars` 仅测试注入，生产不传）。`fastModel` 时只取 `bars.perpBars(def.symbol, '1h', 300)`；`featureSet(fast)`/`barEvidence`/`hourlyReturns`/`tape`/`spark`/`lastBar`/`pct24` 与 classic 完全同源；`describeRegime(fast, null, …)` fast-only；`matchStrategy`/`combine`/`chan`/1d 全部跳过；`composeEntryDecision` 用 stub `combined={net:0,direction:'flat',contributions:[],weightedTotal:0,weightTotal:0,affinity:0}` + 原 `overlay`/`yx`：
  - covered 有有效模型信号 → primary 分支，direction/size/net/conviction/modelVersion/modelPlan（entry/stop/target1/target2/stopDistance）与 classic 完全一致（mock 单测逐字段对比）；`modelPlan` 只用 forecast up/down+price，不需要 ATR。
  - covered 无有效信号（stale/lowConf/expired/version_mismatch/awaiting/no_forecast）→ `yxPrimary` 分支 net 0/direction flat/plan null → `modelUpdatePolicy` 原样（无仓不开仓；有仓按 `stalePolicy` flatten→`model-unavailable`/hold；`neverSeen` 宽限保留）。**classic 分数不会开 covered 仓**。
  - veto → 与 classic 一样 flat/no plan/`modelUpdatePolicy` 拦截。
  - 非 covered → 不进入快速路径，完整 classic evaluate（`signal.engine='classic'`，`yuanxi=null`）。
- 风控保护（防呆，宁慢勿错）：
  - `memory_core` 中该标的只要存在 **regime-specific 行**（`regime != '*'`，任意 quality——exact `ok` 可遮住 wildcard `caution`）→ 该标的回落 classic（1d 精确 regime，保 `gateFor`/`risk.regimeFlip` 语义）；查询失败 → 本 tick 整体禁用 fast（不假设安全）。
  - 该标的 **有持仓**（`paper.loadState().positions` 有 key）→ 回落 classic（`risk.assess` 的 `regimeFlip`/`regime.tone` 用 exact regime；平仓/止损/移动止损本身仍由 `paper.step` 按 price/high/low/plan 执行，fast 字段也够，但持仓仍保守走 classic）；读取账本失败 → 本 tick 禁用 fast。
  - 其余仍走原逻辑：`modelRiskBias`（`item.yuanxi.size`）、`sizing` 风险核/组合/相关性、`identifyPlan`（`tradePlan`）、`paper.step`、`evaluateHolding`、`barEvidence`/`usableMark`（`source=okx-swap`、`dataQuality=live`）。
- 仅 fast 路径、仅 covered 的可见差异（写测试锁定）：`signal.contributions` 只有 `[yuanshi]`（classic 时为模型+经典贡献）；`signal.baseNet/weightedTotal/weightTotal/affinity=0`；`trend126/slow=null`；`chan=null`（非 cn 本来 null）；`regime` 为 fast-only（`slow=null`，不参与 `matchStrategy`）。**交易方向/size/entry/stop/target/ATR/evidence/hourlyReturns/yuanxi 信息不变**。`yuanxi` 解包/`signal.modelSize` 仍取模型 size。
- 观测：`snapshot.timing.fastPath = { setting:'auto|on|off', enabled, fast, classic, evalConcurrency }`；`evaluate` item 多一个 `fastPath: boolean`（仅调试/测试）。
- 前端修正：`d01-quant/client.js` 的「本标的的代入」在 `signal.engine==='yuanxi' && (active.yuanxi.valid || active.fastPath)` 时显示模型公式（`net = 模型方向 × conviction`、modelSize/modelNet/阈值），不再显示 classic 的 `Σscore ÷ Σweight`（fast 路径下为 0/0）；`Σ贡献` 行改为“模型主决策：经典策略分不参与”。旧 classic 显示不变。

### 9.4 UI

- `packages/cockpit/client.js` macro forecasts 表：`MACRO_FORECAST_PAGE_SIZE=25`；`forecasts.length>25` 时显示 summary（`有效 {valid} / 共 {total} · 版本 {version} · 阈值 {threshold}`）、上一页/下一页、`第 x / y 页`、`显示 a–b / 共 total`、收起/展开按钮；表体只渲染当前页 `forecastRows`（`data-macro-forecast-row`）；页码随 `forecasts.length` 变化重置（`useEffect`），越界自动 clamp；**≤25 行（旧 4 币）不显示 summary/pager/toggle，表格原样**。数据仍全量进入 `yuanxi.forecasts`（引擎/状态不受分页影响）。
- `packages/d01-quant/client.js` 量化池：`allKeys>24` 时显示搜索框（匹配 key/base/中文名/英文 label）、`显示 x / y`、展开全部/收起、`全选当前列表 (n)`（只加当前可见/筛选结果，仍走 `saveSettings({universe})`；保持已有 active）、无匹配提示；默认折叠为 24 个 chips。≤24 个（旧 20 池）**不显示任何新控件，视觉不变**。`toggleUniverse`/`addSymbol` 语义未动。
- 根 `client.js`：`node scripts/bundle-client.mjs` 从三个 `packages/*/client.js` 重建（`--check` 已 up to date，脚本输出 870,902 字符）。**该重建同时纳入了会话前（17:28）另一位 agent 对 `packages/d01-quant/client.js` 的既有改动**（“live 时改 margin/leverage 立即下发 OKX”那几行，非本任务），因为根 bundle 必须与 packages 一致；本任务未改该逻辑。重建前备份在 `%TEMP%\d01-root-client-backup-20261218-182857.js`（旧 912,778 字节）。

### 9.5 性能估算（mock 实测 + 请求数推算；不夸大）

实测（本机、mock 1h/300 + 1d/150 bars、无网络、JIT 预热后、单进程顺序 evaluate）：

- fast 路径 172 标的：**190.4ms 总 / ~1.11ms/标的**；
- classic 20 标的：23.1ms / ~1.16ms/标的（单标的冷/热约 1.2ms）。
→ **CPU 不是主要矛盾**（fast 仍算 `featureSet`+fast-only regime，`combine` 本身很便宜；mock 下 fast 与 classic CPU 差很小）。fast 的收益主要是 **bars 请求数/1d 依赖**，不是 CPU；以上不是真实 tick 压测（真实 I/O、代理、429 未计）。

请求数（172 全 covered，fast 生效）：

- OKX live（`venue=okx && live`）：每标的 1 个 1h 请求 → **172 请求/60s 周期**（classic 会是 172×2=344）；1d 不请求。
- paper 模式：fullmarket-only 标的 OKX 优先（新路由）→ 1 请求/标的；非 legacy 之外的旧 curated（BTC/ETH/NVDA/SPY/QQQ…约 15–20 个）仍 FAPI→OKX（最多 2）；合计约 **190–200 请求/周期**（未改路由前最坏 344）；classic 会是最多 688（1h+1d 各 FAPI/OKX）。
- 旧 4 币：8 请求/tick；eval 并发 8、bars 并发 6 → 仍 2 波左右，无回归。
- 旧 20 classic：40 请求/tick；稳态 20 个 1h/60s + 20 个 1d/300s（≈24–40/min）；eval 并发 8 → 3 波（旧为 20 并发 1 波），延迟略增但更稳。

wall-clock 估算（bars 并发 6，假设 OKX 经代理 200–400ms/请求）：

- 172 fast OKX live：172/6 ≈ 29 波 × 200–400ms ≈ **5.8–11.6s**（冷启动/缓存过期那一 tick；60s TTL 内两个 20s tick 命中缓存几乎即时）。若延迟 >600ms 或 paper 多请求，可能接近/超过 20s tick → 可把 `D01_BARS_CONCURRENCY` 调到 8–10（注意 OKX 约 40 req/2s 限频，6–8 较稳）、或接受偶尔 1 个 tick 拉长（runner 是顺序 sleep，不会叠加）；**不需要为此降低 universe**。
- 旧 20 classic 首 tick：40/6 ≈ 7 波 × 200–400ms ≈ 1.4–2.8s；旧 4 币约 2 波 ≈ 0.4–0.8s。稳态 1d 命中 300s 缓存后只刷新 1h。
- 若 429：`retryTransient` 不重试 429；该标的走 OKX/其它 fallback 或磁盘 last-good（`qualityOf='cached'`，`usableMark=false` → 不开新仓/不误用为 live）；`dataNotes` 可见。
- 真实联调建议：先 paper + `D01_MODEL_FAST_PATH=0` 对比一次 fast/classic 信号一致（或跑新 fast path mock 测试）；确认 OKX 延迟/429 后调 `D01_BARS_CONCURRENCY`；不压默认 state/实盘 loop。若 172 全市场 paper 首 tick 偏慢，可先切 `venue=okx live`（真实联调时）或用 60–120s tick。

### 9.6 测试（阶段 2）

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --test tests/yuanxi-fast-path.test.mjs tests/yuanxi-pool-ui.test.mjs tests/yuanxi-ui.test.mjs
& $node --test tests/*.test.mjs   # 全量：491 tests / 490 pass / 1 fail（仅旧 Windows symlink EPERM）
```

- `tests/yuanxi-fast-path.test.mjs`：limiter 并发上界/FIFO/reject、`mapSettledLimit` 保序/allSettled、`retryTransient` 仅 transient（不重试 429/451/4xx/格式错）、`envInt`；`D01_MODEL_FAST_PATH` auto/强制/关闭与 eligibility（covered/non-covered/index/cn/regime gate/advisory/非 macro）；4 币 forced fast vs classic 逐字段（direction/net/conviction/modelNet/modelSize/modelVersion/plan/reference/price/ATR/lastBar/evidence/hourlyReturns/yuanxi/predictionId）、veto、非 covered classic、fast 只请求 1h；全市场 stale covered fast → flat + `modelUpdatePolicy` close-only/flatten/hold 与 classic 一致、非 covered classic；bars/engine 源码接线（limiter/TTL/OKX-first/无全量 Promise.allSettled）。
- `tests/yuanxi-pool-ui.test.mjs`：量化池 >24 搜索/折叠/全选/旧池不变/保存路径/i18n 双语；根 bundle 已含。
- `tests/yuanxi-ui.test.mjs` 追加：172 行分页（25/页、7 页、末页 22 行、range/页码/summary/上一页/下一页 disabled）、折叠/展开保留页、≤25 行旧渲染（无 pager/summary/toggle）。
