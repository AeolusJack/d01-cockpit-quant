# Fullmarket paper 数据路径修复（D-01 · task-55）

> 2026-12-18。目标：让 D-01 的 `fullmarket v2` paper 用**真实 OKX SWAP 1h**（与模型 forecasts 同源）跑起来：172/172 instruments、无 `data_degraded`、`低置信/无信号`原因可解释；US 日线替代仍 degraded/blocked；不伪造 live、不关风控、不改默认 state、不真实下单。
>
> 改动：新 `quant/bars-okx.js`；改 `quant/bars.js`；协调小改 `quant/yuanxi/provider.js` + `quant/yuanxi/macro.js`（lowConf 状态/trace 字段，market-engine-dev 同意，未动 trace.js/engine.js/index.js）；测试 `tests/fullmarket-paper-data.test.mjs`（11 条）+ 更新 `tests/yuanxi-fast-path.test.mjs` 的 bars 静态断言；本文件。

## 1. 审计（只读默认 state；2026-12-18 20:12–20:20 本地）

### 1.1 现状（修复前，snapshot 20:13:27）
- `universeSize=172`，`instruments=157`（19:24 时 153，随 tick 在 153–157 间变动）；**缺失 15**：`AXISUSDT, BASEDUSDT, BTWUSDT, DGAIUSDT, FARTCOINUSDT, GRVTUSDT, MINIMAXUSDT, OKBUSDT, PIEVERSEUSDT, PONSUSDT, POPMARTUSDT, RIVERUSDT, SOFTBANKUSDT, US100USDT, ZHONGJIUSDT`（全是 OKX-first 的全市场新标的；本次 OKX 请求失败且无缓存）。
- `failures` 全部只报 Binance FAPI `418`（IP ban `-1003`，到 ~21:30 本地）；**OKX 的失败被 catch 吞掉**，看不到真实原因。
- `dataNotes=118`：`degraded 112`（65 条「现货替代永续，仅供研究」+ 47 条「美股永续源被区域限制（fapi 451），改用腾讯日线代替 1h」）+ `cache 6`。
- `instruments.dataQuality`：`degraded 109 / live 42 / cached 6`；`evidence.source`：`binance-spot 61 / null 47 / okx-swap 26 / binance-perp 23`；`evidence.reason`：`unverified-contract-source 60 / stale-or-future 48`。
  - 47 条腾讯日线 = US 15 个 + **不在 `CRYPTO_BASES` 的新 alts**（FARTCOIN/ANTHROPIC/… 被当成 US equity）。
- trace ring（20:13）：`reasonCode`：`data_degraded 128 / model_unavailable 83 / below_threshold 42 / order_rejected 4 / closed_other 3 / position_open 2`；`action`：`blocked 128 / skip 83 / watch 42`。
- 用户可见：`有效 0/172`、`model.valid=false`、`risk.blockReasons=[data_degraded]`、全部 `blocked/data_degraded`。

### 1.2 根因（实测）
1. **OKX 本身可达、172 个 USDT 永续都有真实 1h**：隔离 `D01_STATE_DIR` 只读 probe（`net.json` direct 与 proxyOnly 均 200）：`BTC/RKLB/NVDA/XAU/SPCX/O/ORCL/AAPL-USDT-SWAP` 用 `bar=1H` 返回真实 K 线；D-01 `perpBars` 各 300 根 `{source:'okx-swap'}`，last ts `12:00Z`。
2. **限流**：`perpBars` 以前对 172 标的用 `createLimiter(6)`（≈20 req/s）并发打 OKX 公共 candles（限额约 20 req/2s），`limited()` 的 `retryTransient` 只重试瞬态、**429/50011 不重试、无令牌桶** → 约前 26–40 个成功，其余失败；失败后回退 Binance FAPI（418）→ 现货 → 腾讯日线/缓存/缺失。`okx-first` 以前仅对 `!LEGACY_PAPER_BASES && isFullmarketSymbol`，BTC/ETH/…/NVDA/TSLA 等仍先打已封的 FAPI，雪上加霜。
3. **降级/陈旧标记不清理**：`degraded.delete(key)` 只在 Binance FAPI 成功分支；OKX 成功/快照成功都不清 `degraded/stale`（`qualityOf` 同时看 `q.bars.perp.*` 与 `q.bars.okx.v3.*` 两套 key）→ 曾经回退过现货/日线的标的即使后来 OKX 成功也仍显示 degraded/cached。
4. **权威同源源未接入**：`C:\deepseek-harness\fullmarket-live-data\bars\` 有 **172 个 `.npz`**（不是 `.jsonl`；keys `ts_ms/open/high/low/close/volBase/volQuote/venue/source/rows`；最新 ts `12:00Z` tail，refresh 12:03Z；`refresh_status`: boundary 12:00Z / latestClosed 11:00Z / tail 12:00 in_progress）；D-01 未读它，全程走网络碎片源。
5. **highConf 映射不是 bug**（见 §2）；**有效 0/172 是模型 4h 无 highConf** + trace 把 lowConf 落到 `model_unavailable`（`prepareYuanxi` macro `status` 没带 `forecasts`，trace `forecastByKey` 空）。

## 2. highConf / forecast 映射核对（真实 live rows，20:12–20:20）
- `forecasts.jsonl` 1344 行 = `live 688` + `warmup 656`。live 分布：
  - `12:00Z slot`：`4h|1` 172 + `12h|1` 172；`00:00Z slot`：`24h|1` 172；`08:00Z slot`：`8h|1` 172。
  - **highConf（`highConf:true`）：23 = `12h|1` 20（DOT/EIGEN/ETHFI/FARTCOIN/FLOKI/ICP/…；confidence 0.144–0.173、short、validUntil 次日 00:00Z）+ `24h|1` 3（00:00Z slot，validUntil 23:59:59Z）。`4h|1`=0，`8h|1`=0。**
  - `4h|1` 最高 confidence **0.10218525（SHIBUSDT）< deploy threshold 0.14326604**；其后 MSTR 0.0948、BMNR 0.0837、AVAX 0.0827 → 全部 `highConf:false`；是**模型本身**没有 4h 高置信，不是 D-01 漏识别。
- 映射规则核对（`quant/yuanxi/macro.js`）：`profileKey='4h|1'`；`entryMs = slot − 1`（4h/12h/24h 行均 `1797595199999` 等 ✓）；`version == deploy.version` ✓；`now >= ts` ✓；`validUntilMs` `12:00Z+span−1` ✓；`row.highConf===true && confidence >= threshold && prob 有限 && direction∈{long,short}`；阈值取 deploy 0.14326604。**全部正确**。
- 口径（v2 二分类 / v3 三类）：
  - `prob` = up 概率 = `1 − probDown − probFlat/2`（flat 折半；实测 12h DOT `1−0.62962866−0.06793512/2=0.33640382` ✓；4h SHIB `1−0.28801775−0.219594/2=0.60218525` ✓）。
  - `confidence = |prob − 0.5|` ✓；`direction`：`prob>0.5 → long`、`<0.5 → short` ✓（与 probUp/probDown 排序一致）。
  - D-01 macro 用 `up = prob, down = 1−prob`（二分类）；`probUp/probDown/probFlat` 原三类仅在低置信状态展示中保留（见 §4）。
- 结论：D-01 `yuanxi.timeframe=4h` 下没有任何 highConf 信号 → 全 `no_valid_forecast`；**要让当前 paper 出单必须把 timeframe 切到 12h（20 个 highConf，现在处于 12:00Z slot 有效期内）或 24h（3 个；00:00Z slot，validUntil 23:59:59Z）**；或在有 4h highConf 的边界/重训后自然出现。**不要**为出单降阈值/关风控。默认 state 的 `yuanxi.timeframe` 由 lead/activation 决定（我未改默认 state）。

## 3. 修改内容
### 3.1 新 `quant/bars-okx.js`（OKX SWAP 1h 双源）
- **A. collector 权威快照（paper-only）**：`readFullmarketSnapshot(symbol, {limit, now})`：
  - 读 `fullmarket-live-data/bars/<SYM>.npz`（手写 ZIP + NPY 解析，支持 `<f8/<f4/<i8/<i4` 等；也支持 `.jsonl`/`.json` 兼容）→ `[ts,o,h,l,c,vol]`；按文件 mtime/size 缓存（最多 800 根/标的）。
  - **新鲜度**：`lastTs <= now+5min` 且 `now − lastTs < 2h`（与 `usableMark` 的 2h barStart 窗一致；`D01_FULLMARKET_SNAPSHOT_MAX_AGE_SEC` 可调，默认 7200）；不新鲜/缺失/损坏/不足 60 根 → 返回 `null`（不拿旧数据充 live）。
  - meta：`{source:'okx-swap', origin:'fullmarket-live-data', instId, confirm}`（**真实 OKX SWAP 1h**，与 forecasts 同源；`origin` 只在 paper 快照出现）。
  - **仅 paper**：`bars.js` 里 `isPaperFullmarket = isFullmarket && venueInfo().live !== true`；**live venue 永不读快照**。
- **B. OKX 直连（paper fallback + live 唯一 OKX 源）**：`okxSwapBars(symbol, interval, limit, {endTime})`：
  - `instId = ${base}-USDT-SWAP`（`OUSDT → O-USDT-SWAP` 已验证）；`bar=1H/1D`；`candles` 最新页 + `history-candles&after=` 续页（limit≤300 一页；>300 续页）；行 `[ts,o,h,l,c,vol,{source:'okx-swap', instId, confirm}]`；过滤坏行、升序、`slice(-limit)`。
  - **共享令牌桶**：`D01_OKX_RPS=8`（默认）、`D01_OKX_BURST=4`；每次尝试（含重试）先取 token；无需再叠加 `limited()` 并发槽。
  - **重试**：`D01_OKX_RETRIES=3`；429/500/502/503/504/超时/网络/OKX `50011/50013/50026/50004/50005` 指数退避（300ms×2^n+jitter，上限 4s）；非重试 code（如 51000 参数错）立即抛。`useProxy:true`（已知代理先走代理，否则 direct→proxy 回退）。
  - 可观测：`okxStats()`（requests/retries/rateLimitHits/sleptMs/bucket/lastError）、`resetOkxPacingForTests()`。
- 另：`snapshotFreshness()`、`fullmarketSnapshotInfo()`（只读健康摘要：dir/files/lastTs/ageMs/fresh/refreshBoundary…）；`fullmarketLiveDir()`：`D01_FULLMARKET_LIVE_DIR` → `D01_FULLMARKET_DIR`（自动识别 seed/live）→ 默认 `C:\deepseek-harness\fullmarket-live-data`。

### 3.2 `quant/bars.js`
- `perpBars` 的 OKX 路径改为：
  - `isPaperFullmarket`（`/USDT$/ && isFullmarketSymbol && !venueInfo().live`）或 `okxLive` → **OKX-first**（不再先打已封的 FAPI；fullmarket catalog 存在时 legacy BTC/ETH/US 等也走 OKX）；无 catalog 的 legacy 4-coin 仍 FAPI-first（旧行为）。
  - `okxRows`：`cached(okxCachedKey, ttlFor(interval)) → withLastGood(okxStoreKey, …)`；paper fullmarket + 1h + 无 endTime 时**先读新鲜快照**，否则 `okxSwapBars` 直连（既有 last-good 磁盘缓存兜底）。
  - 新增 `rowsFresh(rows)`（2h 内、非未来）与 `clearQuality(symbol)`：OKX/FAPI/快照**真实新鲜**成功时清 `stale`/`degraded`（两套 key），让 `qualityOf` 回 `live`；陈旧/降级结果不清（保持诚实的 `cached/degraded`）。
  - OKX 失败后的旧回退链保持不变：Binance FAPI → 现货镜像（`degraded: 现货替代永续`）→ 腾讯日线（`degraded: 美股永续源…代替 1h`）/旧 cache → 失败。**不拿日线冒充 1h**；US 无真实 1h 时仍 degraded → `usableMark=false` → paper 不开新仓。
- 移除旧 `okxPerpBars`（`proxyOnly:true`、无 pacing/重试）。
- 未改：`bar-evidence.js`（`barEvidence/usableMark` 门槛不变：source 必须 `binance-perp`/`okx-swap`，barStart 2h 内）；`paper.step`、`risk`、`blockAll` 均未放宽。

### 3.3 lowConf 状态/trace 小改（`quant/yuanxi/macro.js` + `provider.js`；market-engine-dev 协调同意）
- `macro.js`：`evaluateMacro` 的 `analysis`（外层作用域）为每个目标记录 **best lowConf row**：`{confidence, prob, probUp, probDown, probFlat, direction, highConf, threshold, tsMs}`；`macroStatusView` 非信号 forecast 行现在带 `confidence/prob/probUp/probDown/probFlat`（原始三类）、`highConf:false`、`lowConfidence:true`、`lowConfDirection`、`lowConfDirection`（`direction` 仍 `flat`，不伪造方向）、`reason` 仍 `low_confidence/no_forecast/expired/version_mismatch/...`；有效信号行不变（`up/down` 二分类）。
- `provider.js`：`prepareYuanxi` macro 分支在 `prepared.status` 上挂 `forecasts = macroStatusView(...).forecasts`（try/catch，仅展示；信号不变）。→ `snapshot.yuanxi.status.forecasts` 172 行；trace `forecastByKey` 命中 → `deriveOutcome` 走 `forecast.reason==='low_confidence'`；`buildModelView` 显示 `highConf:false / confidence / threshold / probUp/Down/Flat / staleReason:'low_confidence'`。
- 未改 `trace.js`、`engine.js`、`index.js`；entryMs：非信号行=slot（现行），原始 live 行=slot−1；docs 记录。
- 经 market-engine-dev 热修：`analysis` 声明提前到 `evaluateMacro` 外层（避免块作用域 ReferenceError）；本文件所述为热修后状态。

### 3.4 降级闸门（结论：按标的已细化，无需放宽，反而随来源修好而放行）
- 闸门现状（读码确认）：`paper.step` 逐条 `updates` 跳过 `dataQuality !== 'live'`；`usableMark` 要求 fresh(<2h)+`source∈{binance-perp, okx-swap}`；`trace.blockReasonsFor` 对每个 instrument 单独加 `data_degraded`；`blockAll` 不含 degraded（不是 any→all）。之前 109 degraded 标的被 blocked；RKLB/XAU 等 live 的只因 lowConf skip，证明 per-symbol。
- 修复后：172 全部 `okx-swap` + fresh → `dataQuality:live` → `data_degraded` 0；`paper.step` 放行（12h 20 highConf → 6 开仓）；US 日线/现货替代仍 `degraded` → 仍 blocked；**未关风控**：12h tick 中风险监控因 5 个 `regimeFlip`（模型 short vs 1h trendUp）触发 `derisk` 并冻结新开 → 20 highConf 中仅 6 开仓、14 `risk_frozen`（风控按设计生效）。
- live 更严格：快照仅 paper；`okxLive` 直连 OKX（+旧 FAPI/降级链）；不伪造 live；模拟/真实下单未触发（隔离副本 `trading.mode=paper/liveEnabled=false`）。

## 4. 验证（全部隔离/只读；未改默认 state、未真实下单、未 build/install/restart）
1. **单测**：`node --test tests/fullmarket-paper-data.test.mjs` → **11/11**（OKX 解析/instId/pagination、429+50011 重试退避、非重试、令牌桶等待、NPZ/JSONL 快照读取、fresh/stale/future/corrupt、paper fullmarket 快照→live、US 日线 degraded、4h lowConf vs 12h/24h highConf 映射、`prepareYuanxi.status.forecasts` 挂载 & lowConf 字段）；相关旧测（fast-path/macro-engine/macro-fullmarket/provider/paper/fullmarket-universe/decision-trace/paper）**53/53**；`yuanxi-fast-path` 的 bars 静态断言已按新 OKX 路径更新（令牌桶/retry/同源快照/清标记）。
2. **172 全量只读 probe（隔离 D01_STATE_DIR；真实 `fullmarket-live-data`，只读）**：
   - 快照路径：**172/172 ok，fail 0，0 网络请求，847ms**；rows 216–300；last ts 全 `2026-12-18T12:00:00Z`；`source:okx-swap 172`、`origin:fullmarket-live-data 172`、`qualityOf:live 172`、`barEvidence quality:live 172`、`usableMark:true 172`；`staleSources=[]`。
   - 直连 OKX 路径（禁用快照模拟 stale）：**172/172 ok，fail 0，173 请求，0 重试，0 次限流，31.7s**（8 req/s 令牌桶；旧并发 6 约 20 req/s 会 429）；rows 216–300；last ts 12:00Z；`okx-swap 172 / live 172 / usable 172`；`staleSources=[]`。
3. **隔离副本 engine tick（默认 state 复制，`trading.mode=paper/liveEnabled=false`，`D01_STATE_DIR` 指向副本；默认 state 只读未动；当前工作树含 engine 的 dual 代码）**：
   - **timeframe=4h（默认配置）**：tick 13.8s；`instruments 172 / failures 0 / dataNotes 0`；`dataQuality:live 172`、`evidence.source:okx-swap 172`；`yuanxi covered 172 / signals 0 / status.forecasts 172`；`risk low/off`、`openPositions []`；trace 当前 tick：`low_confidence 170`（+ 2 条复制来的旧 close/rejected）+ **`data_degraded 0 / model_unavailable 0`**；例 SHIB：`action skip / reasonCode low_confidence / "模型低置信（confidence 0.10 / threshold 0.14）"`，`model={valid:false, highConf:false, confidence:0.1022, threshold:0.1433, probUp:0.492388, probDown:0.288018, probFlat:0.219594, probSource:'trinary', staleReason:'low_confidence'}`、`barsQuality:'live'`；`forecasts` 172 行 `reason:low_confidence`。→ 数据修复生效、低置信原因清晰；4h 无 highConf 所以 0 开仓符合模型。
   - **timeframe=12h（隔离副本配置改 12h；默认 state 未改）**：tick 14.7s；`instruments 172 / failures 0 / dataNotes 0 / live 172 / okx-swap 172`；`yuanxi signals 20 / covered 172 / fastPath 157 fast + 15 classic`；`risk medium/derisk（5×regimeFlip）`；**paper 开仓 6 个 short**：`DOTUSDT, ETHFIUSDT, FARTCOINUSDT, ICPUSDT, INJUSDT, LDOUSDT`（paper.json positions 6；`trades 2→7`；execution `trade:open 6 / decision:open-short 6 / decision:not_executed 14 / risk:derisk 1`；`paper.trades 7`）；trace 当 tick：`highConf 20 → entry/open 6 + risk_frozen 14`；highConf 行 `model.valid:true, highConf:true, confidence 0.144–0.174, threshold:0.1433, probSource:'binary_up_down', probUp=prob, probDown=1−prob`；低置信 152 行显示 `staleReason:'low_confidence'`、`highConf:false`、confidence/prob 三类。→ **paper 出现真实 paper open/filled；风控仍生效（14 个被 risk_frozen）**。
4. **真实环境只读**：默认 state 未被本次测试写入（只读快照/副本）；默认 running loop（pid 6420/33888）与旧版 1.0.65 未重启/未替换；无真实下单。
5. **全量测试**（20:21，含他人并行改动）：`node --test tests/*.test.mjs` → **678 tests / 675 pass / 3 fail**；3 个失败均与本任务无关且为并行 in-flight：① 旧 Windows symlink `EPERM`（环境）；②③ `bundle --check` 报 `client.js is stale`（`packages/d01-quant/client.js` 20:21:21 / `packages/cockpit/client.js` 20:17:55 被 ui/evidence 改动后尚未重新 `node scripts/bundle-client.mjs`；本任务未改 client/UI）。本任务新增/相关测试全部通过；待 ui-dev/lead 重新 bundle 后这两项应恢复。

### 复现（隔离，不碰默认 state）
```powershell
$env:D01_STATE_DIR='<临时目录>'; $env:D01_FULLMARKET_LIVE_DIR='C:\deepseek-harness\fullmarket-live-data'
node -e "const b=await import('./packages/d01-quant/quant/bars-okx.js'); console.log(b.fullmarketSnapshotInfo())"
# 全量 172：对 universe 每个 key 调 bars.perpBars(key,'1h',300) 并统计 source/quality/usable
```
`node --test tests/fullmarket-paper-data.test.mjs`；隔离副本 tick 用 `engine.snapshot({tick:true})`（`D01_STATE_DIR` 指副本；副本 `config.yuanxi.timeframe='12h'` 才会因当前 12h 20 highConf 出单）。

## 5. 生效与后续（给 lead / activation / ui / market-engine-dev）
- **需 lead 打包/安装/重启** 后运行版才用上 bars 修复 + provider/macro lowConf 字段（本次按约束未 build/install/restart；默认 state 未动）。
- **让当前 paper 立即交易**：把 `config.yuanxi.timeframe` 从 `4h` 改为 **`12h`**（`horizonBars:1`；12:00Z slot 的 20 个 highConf 在 00:00Z 前有效）或 `24h`（3 个，validUntil 23:59Z）；这是模型配置/activation 决策，**不是数据修复能改变的**（4h 0 highConf=模型本身）。不改阈值、不关风控；paper 模式、`liveEnabled:false` 下验证安全（隔离副本已出现 6 个 paper open）。
- **UI（ui-dev）**：`有效 0/172` 在 4h 下应解释为「4h｜highConf 0（低置信 172）」而非 `invalid/model_unavailable`；`/yuanxi/status` 的 `forecasts[].reason`（`low_confidence/no_forecast/expired/version_mismatch`）+ `lowConfidence/confidence/prob*`、trace `reasonCode:'low_confidence'`、`model.highConf:false/confidence/threshold` 均可直接展示；建议显示分 profile highConf 数（4h 0 / 8h 0 / 12h 20 / 24h 3）；`valid` 仅 highConf 且阈值通过。
- **trace/explain（market-engine-dev/evidence-dev）**：trace.js 未改；现有 `forecastOutcome`/`buildModelView` 直接消费我们挂的 `status.forecasts`；evidence-dev 的 explain 已映射 `lowConf/low_confidence`；`entryMs` 非信号行=slot（原 live 行 slot−1），docs/字段说明注意。
- **限制/未做**：
  - collector 快照只在 **paper**、**1h**、**<2h fresh** 时使用；`live` 执行价只走 OKX 直连/旧链，绝不用静态快照；`origin:'fullmarket-live-data'` 可审计。
  - 快照 stale 后自动切 OKX 直连 172（~32s/轮，8 req/s）；4h 刷新（xx:03Z）后快照再新鲜；16:03Z 边界 tick 可能与 refresh 并发（两者各自限速；失败由 retry/回退/下一 tick 处理）。如请求量大可调 `D01_OKX_RPS`（不建议 >9–10，OKX 公共限额约 20/2s）。
  - 快照为 `.npz`（collector 契约），不是任务文字里的 `.jsonl`；已兼容 `.jsonl/.json` 读取；无需改 collector。
  - 12h 隔离验证中 14 个 highConf 被 `risk_frozen`（regimeFlip derisk）是风险核按设计；非数据/非 bug。paper 开仓 6 个为 `maxPositions`/风险预算内结果；不代表生产应跳过风控。
  - `dataNotes` 仍会记录任何真实回退（现货/日线）；本次修复后 172 全 live 故为空；若未来某标的 OKX 无 1h/快照缺失，仍会 degraded+blocked（correct）。
  - 未改 client/UI/engine/index/trace；未改默认 state/config；未 build/install/restart/commit；未真实下单。
