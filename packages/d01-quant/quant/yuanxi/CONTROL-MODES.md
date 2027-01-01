# 经典策略 × 量化模型 协同控制（`yuanxi.control`）

状态：已实现（task-46，离线 mock 验证）。**未配置 `control.mode` 时旧语义逐字段不变**：`engine=macro` 下 covered 用模型、非 covered 经典、`mode=primary/advisory`、`autoFallback`/`fallbackEngine`/`stalePolicy`、fastPath 规则全部沿用；旧 4 币/旧 20 品种/`yuanxi/mtf/ys` 测试全过。默认实盘/loop/state/config 未动，未 build/install/重启/commit。

实现位置：
- `quant/yuanxi/arbitration.js`（新）：`resolveControlConfig` / `toStoredControlConfig` / `controlNeedsClassic` / `controlEntryThreshold` / `controlModelExecutes` / `arbitrate`（纯函数）。
- `quant/yuanxi/decision.js`：`composeEntryDecision(..., control)` 只在 `control.mode` 存在时进入 `composeControlDecision`；否则原 primary/advisory 分支原样执行。`yuanxiInstrumentInfo(..., control)` 仅在 control 生效时附加 `control`；`modelUpdatePolicy` 仍只按 `signal.engine`/`info.valid`/`info.direction`/`stalePolicy` 工作。
- `quant/engine.js`：`evaluate` 第 7 参数不变，经 `market.control` 传入；`yxPrimaryActive`/`entryThreshold`/`sizing.bias` 的 control `riskMultiplier`/`updates.modelSize` 按模式适配；fastPath eligibility 按 `controlNeedsClassic`；legacy 路径无 control 字段。
- `quant/config.js`：`saveConfig` 对 `yuanxi.control` 统一归一化/clamp（UI route、/yuanxi/config、脚本、直接 saveConfig 都生效）。
- `packages/d01-quant/index.js`：`/config/save` 接受平铺 `control*` 参数（UI `saveSettings`）；`/yuanxi/config` 接受 `control` 对象或平铺 `control*`；空 `controlMode` 存 `mode:''`（deepMerge 不能用 null 清键），resolve 后为 legacy。
- `packages/d01-quant/client.js`：设置卡独立 section「经典 × 模型 协同控制」（`data-control-panel`，在量化池与数据归档之间；**未触碰**模型版本/注册区，配合 task-47）。
- 测试：`tests/yuanxi-control-modes.test.mjs`（纯矩阵+config）、`tests/yuanxi-fast-path.test.mjs`（control fastPath eligibility + evaluate 集成）、`tests/yuanxi-control-ui.test.mjs`（源码/i18n/路由/bundle）；旧测试未改期望。

## 1. 配置

`config.yuanxi.control`（对象）或平铺 `config.yuanxi.controlMode`（只设 mode）；`control` 也可直接是 string（mode）。`mode` 缺失/为空/非法 = **legacy**（不启用协同控制）。

```json
{
  "yuanxi": {
    "engine": "macro",
    "mode": "primary",
    "control": {
      "mode": "model_primary_classic_aux",
      "modelWeight": 0.5,
      "classicWeight": 0.5,
      "conflictAction": "flat",
      "agreeBoost": 1.2,
      "conflictSize": 0.5,
      "classicVetoConviction": 0.5,
      "modelVetoConfidence": 0,
      "modelPrimaryFallback": "classic",
      "auxPolicy": "ignore",
      "blendThreshold": null,
      "modelLeadOnClassicFlat": false,
      "uncoveredPolicy": "classic"
    }
  }
}
```

| 字段 | 默认 | 范围/枚举 | 含义 |
|---|---|---|---|
| `mode` | `null`（legacy） | 8 个 mode（见 §2） | 协同模式 |
| `modelWeight` | `0.5` | 0..1 | blend 模型权重 |
| `classicWeight` | `0.5` | 0..1 | blend 经典权重（两者按和归一化；和为 0 → .5/.5） |
| `conflictAction` | `flat` | `flat`/`reduce`/`model`/`classic`（`veto`→flat） | 强反向辅助/冲突的处理 |
| `agreeBoost` | `1.0` | 1.0..1.5 | 同向一致时 size/风险乘数（并提高 conviction，上限 1） |
| `conflictSize` | `0.5` | 0.05..1 | `reduce` 时的 size/风险乘数；conviction 保底 0.25（clear 0.24 bar） |
| `classicVetoConviction` | `0.5` | 0..1 | `model_primary_classic_aux` 中经典反向达到该 conviction 才算强冲突（可 flat/reduce/model/classic） |
| `modelVetoConfidence` | `0` | 0..1 | `classic_primary_model_aux` 中模型算“强辅助”的最低 confidence（无 confidence 的引擎用 \|net\|）；0 = 任何有效模型信号（macro provider 只给 highConf live 行） |
| `modelPrimaryFallback` | `classic` | `classic`/`flat` | `model_primary`/`model_primary_classic_aux`/`blend` 在模型无效时的回退 |
| `auxPolicy` | `ignore` | `ignore`/`veto` | 辅助侧缺失/弱时：忽略（默认）或阻止新开仓（flat） |
| `blendThreshold` | `null` → 0.24 | 0.01..1 | blend 最小 \|score\|；也是 blend 的 `entryThreshold` |
| `modelLeadOnClassicFlat` | `false` | bool | `classic_primary_model_aux`：经典无入场信号时是否允许有效模型领跑 |
| `uncoveredPolicy` | `classic` | `classic`/`flat` | 所有控制模式下非 covered 标的：经典（默认）或空仓 |

保存/校验：
- UI 设置卡 → `saveSettings({ controlMode, controlModelWeight, ... })` → `/config/save`；`/yuanxi/config` 可发 `{ control: {...} }` 或平铺 `control*`。
- `saveConfig` 对 `yuanxi.control` 再做一次 `toStoredControlConfig`（clamp/enum）；`resolveYuanxiConfig` 也归一（手动改 config 也不会越界/崩溃）。
- 平铺 `controlMode` 与 `control` 同时保存时，`controlMode` 折叠进 `control.mode`，旧平铺值清为空串；只更新 `control.agreeBoost` 之类的部分字段不会丢掉当前模式（`saveConfig`/路由都从已解析的当前 control 合并）。
- activation-dev（task-47）的 activate 同时写 `yuanxi.controlMode=<mode>` 与（若有）`yuanxi.control.mode=<mode>`；经 `saveConfig` 后实际存储为 `controlMode:''` + `control.mode:<mode>`（`controlModeOf` 读嵌套可识别）。rollback 恢复 `controlMode:''` + 旧 `control.mode` 不会清掉嵌套模式；**裸 `controlMode:''`（无嵌套 mode）才清回 legacy**。若外部代码直接读 `yuanxi.controlMode` 请改用 `controlModeOf`/`resolveYuanxiConfig(config).control.mode`。
- 恢复旧行为：UI 选「旧行为」→ `controlMode=''`；或 `saveConfig({yuanxi:{control:{mode:''}}})`；`control.mode` 空/缺/非法都走 legacy。
- `publicConfig().yuanxi.control` 暴露；`yuanxi/status` 的 `config.control` 仅在 control mode 生效时出现（旧状态 shape 不变）。
- 观测：control mode 生效时 `snapshot.yuanxi.control` = 归一化配置；每个 `item.control` / `item.signal.control` / `item.yuanxi.control` = 该标的仲裁审计（`mode/driver/engine/modelValid/modelDirection/modelConviction/modelSigned/classicNet/classicDirection/classicConviction/agree/conflict/score/weights/riskMultiplier/effectiveSize/fallback/modelLead/classicUsed/modelUsed/vetoed`）；legacy 不添加这些字段。`timing.fastPath.controlMode` 也会显示（仅 control mode）。

## 2. 模式矩阵

记号：
- `M` = covered 且 `yx.signals` 有有效信号；`M-` = covered 但无有效信号（lowConf/stale/expired/version_mismatch/awaiting/no_forecast）。
- `C` = 经典分支：`classicNet = (combined.net + LLM adjust) × marketSession.netMult`；`classicDirection = classicNet ≥ threshold ? long : ≤ -threshold ? short : flat`；conviction = \|classicNet\|；plan = `planFor`（ATR/止损/目标）。LLM veto 全局：任何模式都 flat/无 plan。
- 模型：`modelDirection`/`modelConviction = yxSignal.conviction`（macro = sign×convictionFromSize）、`modelSize`、`modelNet`（macro = sign×2×confidence）；`modelSigned = sign(direction) × clamp(confidence != null ? 2×confidence : |signal.net|, 0, 1)`（macro 下等于 `modelNet`）。
- `engine`：`'yuanxi'` = 模型执行（`yxPrimaryActive`、使用 `modelRiskBias`/0.24 入场条/`modelUpdatePolicy` 模型 stale 规则）；`'classic'` = 经典执行（`modelUpdatePolicy` 不拦截）。
- `riskMultiplier`：在 `sizing.bias` 上额外乘的系数（0.05..1.5），最终仍受 D-01 风险核/总敞口/集中度/相关性/冷却/订单结算约束；`effectiveSize = sign × min(0.6, |modelSize| × 乘数)`（blend 为 sign×min(0.6, |score|)）。

| mode | covered 有 M | covered M- | 非 covered | engine | fastPath |
|---|---|---|---|---|---|
| `classic_only` | 经典（模型仅 audit/观察；不在 contributions） | 经典 | 经典 / flat | classic | 禁 |
| `shadow_model` | 经典执行；模型仅 audit 观察（影子对照） | 经典 | 经典 / flat | classic | 禁 |
| `shadow_classic` | 模型执行（同 model_only） | flat + stalePolicy | 经典 / flat | yuanxi（M）/ yuanxi（flat） | 可 |
| `model_only` | 模型执行 | flat + stalePolicy；不用经典 | 经典（默认）或 flat | yuanxi | 可（任意 covered） |
| `model_primary` | 模型执行 | `fallback=classic`：经典执行（engine classic）；`fallback=flat`：flat+stalePolicy（engine yuanxi） | 经典 / flat | 见左 | `fallback=classic`：仅 M 的 covered 可 fast，M- 走 classic；`fallback=flat`：任意 covered 可 fast |
| `model_primary_classic_aux` | 模型为主 + 经典辅助（见 §3.4） | 同 model_primary 回退 | 经典 / flat | 通常 yuanxi；`conflictAction=classic` 时 classic；回退 classic 时 classic | 禁（恒需经典） |
| `classic_primary_model_aux` | 经典为主 + 模型辅助（见 §3.5） | 默认经典不变；`auxPolicy=veto` → flat；经典 flat 且 `modelLeadOnClassicFlat` 才模型领跑 | 经典 / flat | 通常 classic；冲突 `model` 或模型领跑时 yuanxi | 禁（恒需经典） |
| `blend` | 加权分（见 §3.6） | 同 model_primary 回退 | 经典 / flat | 模型侧胜出 → yuanxi；经典侧胜出/flat → classic；fallback flat → yuanxi | 禁（恒需经典） |

补充：
- `uncoveredPolicy='flat'`：非 covered 一律 flat（engine classic，不 closeOnly；已有仓由止损/移动止损管理）。
- `shadow_model` 与 `classic_only` 的模型信息仍在 `item.control`/`item.yuanxi.control` + `yuanxiInstrumentInfo` 可见；`classic_only`/`shadow_model` 不把 `yuanshi` 行放进 `signal.contributions`，不改变经典 `strategyIds`。`classic_primary_model_aux` 会把 `yuanshi` 辅助行放进 contributions（engine 仍 classic → strategyIds 含经典 ids + yuanshi）。
- `classic_primary_model_aux` 的 `conflictAction='model'`/模型领跑：`riskMultiplier = clamp(|modelSize|/0.6, .05, 1)`（经典执行时没有 `modelRiskBias`，用此映射模型仓位大小）；`model_primary*`/`shadow_classic` 的 `modelRiskBias(original size)` 仍走原逻辑，boost/reduce 再乘 `riskMultiplier`。
- `blend` 的 `entryThreshold` = `blendThreshold`（默认 0.24）；`model_*`/`shadow_classic` = 0.24；classic 执行模式 = 原经典阈值（含 `fastTraining` 修正）。

## 3. 公式/语义细节

### 3.1 模型签名分
`modelSigned = sign(modelDirection) × clamp(confidence != null ? 2×confidence : |signal.net|, 0, 1)`。
macro 的 `modelNet = sign × 2 × confidence`，所以 `modelSigned = modelNet`；`yuanshi/mtf/ys` 若无 `confidence` 用 `|net|`（conviction）。`modelWeight`/`classicWeight` 仅 blend 使用。

### 3.2 `model_only` / `shadow_classic`
- M：模型方向/模型 plan；`size/conviction/modelNet` 原样；engine yuanxi；`modelRiskBias` 原逻辑。
- M-：flat/plan null；`modelUpdatePolicy`：无仓不开；有仓且 `stalePolicy='flatten'` 且 `!neverSeen` → closeOnly `model-unavailable`；`hold` 保留；`neverSeen` 宽限。
- 有效 flat target（通用引擎可能）：`info.direction='flat'` → 有仓 closeOnly `model-flat`（旧语义）。
- 非 covered：`uncoveredPolicy`（默认经典）。
- fastPath：任意 covered 可用（fast 路径 `composeEntryDecision` 的 stub combined net=0 → M- flat；不会让 classic 分数开仓）。

### 3.3 `model_primary` / `shadow_classic` 回退
- M- + `fallback=classic`：经典方向/经典 ATR plan；engine **classic** → `modelUpdatePolicy` 不拦截（不会因模型 stale 把经典回退仓平掉）；不触发 stale closeOnly。若经典也 flat → flat/classic、无计划、无 closeOnly。
- M- + `fallback=flat`：flat/plan null；engine yuanxi → `modelUpdatePolicy` 按 stalePolicy（有仓 flatten/hold、neverSeen 宽限）。
- 与 legacy `autoFallback`：`autoFallback` 是 provider 级“全部无信号时整体回退 rules/flat”的旧机制。**配置了 `control.mode` 时它被禁用**（`resolveYuanxiConfig` 返回 `autoFallback:false`；状态里显示 `fallback_disabled/wouldFallback`）：否则零信号 tick 会把 `enabled=false/covered=[]`，`model_only` 会静默变成“经典接管全部”。控制模式下由各 mode 的 `modelPrimaryFallback` / `uncoveredPolicy` / classic fallback 自行决定；`fallbackEngine` 不参与单标的仲裁。**未配置 control mode 时旧 `autoFallback` 语义原样保留**（全部无信号 → rules/flat 旧行为；旧 4 币测试/默认行为不变）。

### 3.4 `model_primary_classic_aux`
- 模型 M：基准 = 模型方向/conviction/net；plan = 模型几何（forecast up/down）。
- 经典 C 同向（classicDirection = modelDirection）：
  - `conviction = clamp(modelConviction × agreeBoost, 0, 1)`；`net = sign×conviction`；`riskMultiplier = agreeBoost`；`effectiveSize = sign × min(0.6, |modelSize| × agreeBoost)`；plan 仍模型几何。`control.agree='agree'`。
- 经典反向：
  - `|classicNet| ≥ classicVetoConviction`（强）：`conflictAction`：
    - `flat`：flat/plan null；engine yuanxi；**不开新仓；已有仓不 closeOnly**（模型 info 仍 valid）。`control.conflict='strong'`。
    - `reduce`：模型方向保留；`conviction = clamp(0.25 + (modelConviction-0.25)×conflictSize, 0.25, 1)`（保底 0.25 仍过 0.24 bar）；`riskMultiplier = conflictSize`；`effectiveSize = sign×min(0.6, |modelSize|×conflictSize)`；plan 模型几何。
    - `model`：模型不变（同无冲突）。
    - `classic`：经典方向/conviction/net/经典 ATR plan；engine **classic**。
  - 弱反向（< `classicVetoConviction`）：忽略（模型不变）；`auxPolicy='veto'` 时改为 flat（`conflict='weak'`）。
- 经典 flat：模型照常；`auxPolicy='veto'` → flat（`conflict='aux_unavailable'`）。
- 模型 M-：`modelPrimaryFallback` 同 §3.3（classic / flat）。
- 模型有效 flat target：flat（`model-flat` closeOnly 沿用）。

### 3.5 `classic_primary_model_aux`
- 经典 C 有方向（classicDirection ≠ flat）：基准 = 经典方向/conviction/net；plan = 经典 ATR。
- 模型 M 且非 flat：
  - `strongModel = valid && (confidence ?? |net|) ≥ modelVetoConfidence`（默认 0 → 任意有效 highConf 模型）。
  - `strongModel` 且同向：`conviction = clamp(classicConviction×agreeBoost, 0, 1)`；`net = sign×conviction`；`riskMultiplier = agreeBoost`；plan 经典；`agree='agree'`。
  - `strongModel` 且反向：`conflictAction`：
    - `flat`：flat/plan null；engine **classic**（不会 closeOnly 已有仓）；`conflict='strong'`。
    - `reduce`：经典方向保留；`conviction = clamp(max(经典入场阈值, classicConviction×conflictSize), 0, 1)`（默认阈值 0.24；保证减仓不会静默变成拦截）；`riskMultiplier=conflictSize`；plan 经典。
    - `model`：模型方向/conviction/net + 模型 plan；engine yuanxi；`riskMultiplier = clamp(|modelSize|/0.6, .05, 1)`；`effectiveSize=|modelSize|`。
    - `classic`：经典不变（模型否决被忽略）。
  - 弱模型（valid 但 confidence < modelVetoConfidence）或模型 flat：忽略；`agree` 不触发；`conflict='weak'`（仅记录）；`auxPolicy` 不作用于弱模型（只作用于无模型/模型缺失）。
- 模型 M-（缺失/低置信/stale）：`auxPolicy='ignore'`（默认）→ 经典不变；`auxPolicy='veto'` → flat/engine classic（`conflict='aux_unavailable'`；已有仓不 closeOnly）。
- 经典 flat：
  - `modelLeadOnClassicFlat=true` 且模型 M 非 flat → 模型领跑：模型方向/conviction/net + 模型 plan；engine yuanxi；`riskMultiplier = clamp(|modelSize|/0.6, .05, 1)`；`effectiveSize=|modelSize|`；`agree='lead'`、`control.modelLead=true`。
  - 否则 flat/engine classic/plan null（模型不领跑）。
- `classic_primary_model_aux` 的 `uncoveredPolicy` 默认 classic。

### 3.6 `blend`
- `wm = modelWeight/(modelWeight+classicWeight)`、`wc = classicWeight/…`（sum=0 → .5/.5）。
- `classicNet` = 经典净分（含 LLM adjust × session.netMult）；`score = wm×modelSigned + wc×classicNet`。
- 模型 M-：`modelPrimaryFallback`（classic 默认 / flat）；M 有效 flat 且 C flat → flat（engine classic，不 closeOnly）；M 有效 flat 且 C 有方向 → 经典侧按 score 计算。
- `|score| < blendThreshold`（默认 0.24）→ flat；engine classic（不 closeOnly；已有仓保留）；`conflict='below_threshold'`。
- 否则 `direction=sign(score)`、`conviction=clamp(|score|,0,1)`、`net=sign×conviction`；`riskMultiplier=clamp(|score|/0.6, .05, 1)`；`effectiveSize=sign×min(0.6,|score|)`。
- plan/engine：模型有效、`wm>0` 且 `direction = modelDirection` → 模型 plan、engine **yuanxi**；否则（经典侧胜出）→ 经典 ATR plan、engine **classic**。`contributions` 同时含模型行 + 经典行。
- `entryThreshold` = `blendThreshold`（engine/paper 同步）。
- 冲突会被权重压平（低于阈值 → flat）；提高/降低模型权重可改变胜方；`blendThreshold` 可放宽/收紧入场。

### 3.7 LLM overlay
- 全局 veto：任何模式都 flat/plan null（`control.conflict='veto'`）；model 执行模式 engine 保持 yuanxi（模型 valid 时不 closeOnly；模型无效时仍按 stalePolicy/neverSeen），classic 执行模式 engine classic（不 closeOnly）。
- 每标的 `adjust`：属于经典分量，随 `classicNet` 进入 blend/classic_primary/model_primary_classic_aux/回退经典/经典模式；`model_only`/`shadow_classic` 忽略（`llmAdjustIgnored` 记录）；`model_primary`/`model_primary_classic_aux` 在模型单独决定且经典未参与（如经典 flat）时忽略，经典参与时生效于经典分量。`classic_only`/`shadow_model` 与旧经典一致。

## 4. fastPath 与性能

`modelFastPathEligible({..., control})` / `controlNeedsClassic`：
- 需要经典的 mode：`classic_only`、`shadow_model`、`model_primary_classic_aux`、`classic_primary_model_aux`、`blend` → **禁用 fastPath**（全部 covered 完整 `evaluate`：1h+1d bars、classic regime/combine、ATR/plan）。
- `model_only`、`shadow_classic`：无需经典 → 任意 covered（含 stale）可 fast（1h only；stale 由模型 flat + stalePolicy 处理）。
- `model_primary`：`fallback=classic` 时仅**有有效模型信号**的 covered 可 fast；M- 需经典回退 → classic evaluate；`fallback=flat` 时任意 covered 可 fast。
- legacy（无 control）：原规则不变（auto 仅 covered.size>4；旧 4 币默认 full classic）。
- `D01_MODEL_FAST_PATH=0` 仍可全局关；`=1` 只解除 legacy auto 限制，不会让需要经典的 control mode 走 fast。
- 有持仓 / 有 regime-specific `memory_core` 行的标的仍回落 classic（task-42 安全防呆），与 control 无关。

性能影响（172 全 covered，沿用 task-42 的并发 6/8、1d TTL 300s）：
- fast 可用模式（model_only / shadow_classic / model_primary + fallback flat、或 model_primary fallback classic 且全有 M）：~172 个 1h 请求/60s 周期（冷 tick 约 5.8–11.6s @200–400ms/请求）；见 FULLMARKET.md §9.5。
- `model_primary` + `fallback=classic` 的请求数介于两者之间：只有 `yx.signals.has(key)` 的 covered 走 1h-only fast，其余 covered 仍 classic（1h+1d）；高置信覆盖率 ~20–30% 时，大部分 covered 仍会走经典评估，别把它当成全量 fast。若全市场想省请求，优先 `model_only` / `shadow_classic` / `model_primary`+fallback `flat`。
- **172 全覆盖 / OUSDT**：真实 fullmarket 池第 172 个是 `OUSDT`（base `O`，单字符）。已把 `quant/yuanxi/macro.js` 的 `TARGET_SYMBOL_RE` 与 `quant/engine.js` 的 `defOf` 统一放宽为 `{1,24}`（`normalizeBase` 原本就允许 1 位），所以 `deploy.symbols` 含 `OUSDT` 时 `macroTargets`/covered 为 172/172、`OUSDT` 不再被 `defs` 丢弃后落到 classic。activation-dev 在 fullmarket 激活时另把 model-executing controlMode 的 `uncoveredPolicy` 设 `flat`、`model_primary` 的 `modelPrimaryFallback` 设 `flat` 作为安全兜底（这是激活时的显式配置，不改变本模块默认：`uncoveredPolicy` 仍默认 `classic`、`model_primary` fallback 仍默认 `classic`）；若 deploy 的 symbols 未列 OUSDT，则 `uncoveredPolicy='flat'` 会让它空仓而非经典。
- 需要经典的 mode（blend / classic_primary_model_aux / model_primary_classic_aux / classic_only / shadow_model）：每 tick 172×(1h+1d) = 344 请求；1d 300s 缓存后稳态以 1h 为主（172/60s），但冷启动/1d 过期 tick 的 344 请求 @6 并发约 **11.5–23s**（200–400ms/请求），可能超过 20s runner tick（顺序 sleep 不叠加，但该 tick 拉长）。**在 172 全市场下使用这些模式前**：先调高 `D01_BARS_CONCURRENCY`（8–10，注意 OKX ~40 req/2s）、或先降低 universe、或做后台 bars 预取（下一阶段）；也可先用 `model_only`/`shadow_classic` 或 `model_primary`(fallback flat) 的 fast 模式跑全市场。不要把这些模式的首 tick 误判为卡死。
- 经典/模型都需评估的 mode 不改变 CPU 量级（mock 单标 ~1.2ms，主要成本是 bars I/O）；`model_only` fast 约 ~1.1ms/标的；见 FULLMARKET.md §9.5。

## 5. UI（`packages/d01-quant/client.js` 设置卡）

独立 section「经典 × 模型 协同控制」：`data-control-panel`（量化池与数据归档之间；不触碰模型版本/注册区）：
- 模式下拉：旧行为 + 8 模式（`CONTROL_UI_MODES`）；下方显示当前模式的说明。
- 条件字段：blend 显示模型/经典权重、融合阈值、模型无效回退；`model_primary` 显示回退；`model_primary_classic_aux` 显示一致加成、冲突处理、冲突减仓（reduce 时）、经典否决阈值、回退、辅助缺失处理；`classic_primary_model_aux` 显示加成、冲突处理/减仓、模型否决置信阈值、辅助缺失处理、经典空仓时允许模型领跑；所有 control 模式显示非 covered 标的策略。
- 生效状态行：`当前生效: <模式> · 加成 ×1.20 · 冲突处理 空仓观望 · 回退 回退经典`（blend 显示权重/阈值；shadow 显示影子对照）；旧行为显示 legacy 文案。
- 保存：`saveSettings({control*})` → `/config/save`（现有通道）→ 下一 tick 生效；保存后 `publicConfig` 回填。i18n：ZH/EN 各 ~45 个 `settings.control.*` key。
- 旧配置：section 仍显示（模式=旧行为），不改变旧行为；旧 4 币/20 品种设置卡其余区域不变。

## 6. 测试

```powershell
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --test tests/yuanxi-control-modes.test.mjs tests/yuanxi-fast-path.test.mjs tests/yuanxi-control-ui.test.mjs
& $node --test tests/*.test.mjs   # 全量（除旧 Windows symlink EPERM 外通过）
```

- `yuanxi-control-modes.test.mjs`：config 默认/非法/平铺/string/clamp/stored 清理/saveConfig/provider/publicConfig；`controlNeedsClassic`/`controlEntryThreshold`/`controlModelExecutes`；8 模式矩阵（模型 long/short/flat/缺失；经典 long/short/flat/强反向/弱反向；covered/non-covered；veto；`modelUpdatePolicy` 有仓/stale/neverSeen/hold）；`classic_only`/`model_only` 172 covered 循环；blend 权重/阈值/胜方 plan；`classic_primary_model_aux` 否决/加成/领跑/弱模型/auxPolicy；`model_primary_classic_aux` 加成/减仓/classic/model/flat/弱反向；shadow；legacy info 不附加 control。
- `yuanxi-fast-path.test.mjs` 追加：control fastPath eligibility（经典模式恒 false；model_only/shadow_classic 含 stale 可 fast；model_primary fallback classic 仅 M 可 fast、fallback flat 可 fast；旧 auto 规则不变）；`evaluate` 集成（legacy 无 control 字段；classic_only engine classic + 经典 ATR plan；model_only engine yuanxi + 模型 plan + fast；stale covered flat/stalePolicy；shadow_classic/shadow_model；model_primary fallback classic/flat；blend score/权重/engine；aux audit；veto）。
- `yuanxi-control-ui.test.mjs`：设置 section 源码/条件字段/生效摘要/saveControl；i18n ZH+EN 全 key；index.js 路由/clamp/保存；根 bundle 已含；无 activation/注册代码。
- 旧测试：`yuanxi-decision`、`yuanxi-macro-fullmarket`、`yuanxi-macro-engine`、`yuanxi-macro-platform`、`yuanxi-fast-path` 旧用例、`yuanxi-scripts`、`config` 等全跑；旧 4 币默认路径无 control → 原分支。

## 7. 风险 / 限制 / 未做

- **预先设定组合**：7 个 mode + shadow；"其他组合"= 用 `modelWeight/classicWeight`、`agreeBoost/conflictSize`、`conflictAction`、`classicVetoConviction/modelVetoConfidence`、`auxPolicy`、`modelPrimaryFallback`、`modelLeadOnClassicFlat`、`uncoveredPolicy` 组合实现；未做用户自定义公式脚本/逐标的分模式（可后续扩）。
- `classic_primary_model_aux` 默认 `modelVetoConfidence=0` 表示任何有效 highConf 模型都算强辅助；若模型噪声大，可设 0.25–0.35（macro 单信号 confidence 0.2–0.5）；低于该值的模型完全不影响经典（不加成也不否决）。
- aux/flat 冲突默认只阻止新开仓，不强平已有仓位（`modelUpdatePolicy` 对 engine classic 不介入；engine yuanxi 且 info.valid 时也不 closeOnly）；只有模型无效的 flat/stale（model_only/shadow_classic/fallback flat/blend fallback flat）或有效 flat target 才走 stalePolicy/model-flat closeOnly。若想“冲突即平仓”，需显式把 `conflictAction` 配为 flat 并注意现有仓位仍需止损/移动止损或手工处理（本任务未改 `paper.step` 退出逻辑）。
- `autoFallback`：控制模式下自动视为禁用（见 §3.3），旧无 control 配置仍按原语义；状态 `fallback` 字段会显示 `fallback_disabled/wouldFallback:true`，不是错误。
- `entryThreshold` 是全局单值：`model_primary*` 用 0.24；`classic_primary_model_aux` 用经典阈值（若用户把经典阈值调很高，模型领跑的 conviction 0.25–1 可能被同一阈值挡住一部分；默认 0.24 无影响）；`blend` 用 blendThreshold（默认 0.24）；`classic_only` 等用经典阈值。未做逐标的阈值。
- `model_primary_classic_aux` 的 `conflictAction='classic'` 与 `classic_primary_model_aux` 的 `conflictAction='model'` 会把 `engine` 切到对方（strategyIds/UI 归因随 driver）；`signal.control` 保留双方数值。
- fastPath 的安全防呆（有持仓 / regime-specific core → classic）优先于 control；因此这些标的即使 model_only 也走完整 classic，但最终仲裁仍按 control 规则。
- 未真实网络/实盘联调（按任务）；未 build/install/重启/commit/默认 state；根 bundle 已在本次重建（若 activation-dev/task-47 之后继续改 `packages/*/client.js`，需再 `node scripts/bundle-client.mjs` 同步一次，避免再次 stale）。
- 未改 `packages/cockpit/client.js`（配置区放在量化设置卡，满足“可配置的地方”；若产品希望同时出现在元始页，可后续在 yuanxi 页加只读状态，注意与 activation-dev 区域协调）。

## 8. 给 lead 的联调/切换步骤

1. 先确认当前 `config.yuanxi.control` 为空/无 => 行为完全旧语义（旧测试/旧 4 币/旧 20 品种）；可直接继续现有默认实盘/loop。
2. 选模式并保存：
   - UI：设置 → 「经典 × 模型 协同控制」→ 选模式/参数 → 自动保存（`/config/save`）。
   - API：`POST /d01/api/yuanxi/config` body `{ "control": { "mode": "model_primary_classic_aux", "agreeBoost": 1.2, "conflictAction": "flat" } }`；或 `/config/save` 平铺 `controlMode=...&controlAgreeBoost=...`。
3. 推荐全市场（172）先用 fast 可用模式：`model_only`（covered 模型独占 + stalePolicy；非 covered 经典）、`shadow_classic`（模型执行、经典观察）、或 `model_primary`+`modelPrimaryFallback='flat'`；`model_primary`+fallback classic 仅对有效信号 fast，stale 回落 classic。
4. 若要 `blend` / `classic_primary_model_aux` / `model_primary_classic_aux` / `classic_only` / `shadow_model`：先小池（旧 4/20）验证；172 下先调 `D01_BARS_CONCURRENCY=8–10`、观察 `timing.totalMs/slowest/fastPath` 与 `failures`（经典全量 1h+1d 冷 tick 可能 >20s，属预期 I/O，不是死循环）；或先降低 universe/等 bars 预取优化。
5. 回滚：把 controlMode 设为空（UI 旧行为）或 `POST /yuanxi/config {control:{mode:''}}` → 下一 tick 回到旧 engine=macro 语义；无需重启/改 state。若需保留模式但关 fast：`D01_MODEL_FAST_PATH=0`。
6. 切模式后看 `snapshot.yuanxi.signals`/`instruments[].signal.engine`、`item.control.mode/driver/conflict/score/riskMultiplier`、`timing.fastPath`；`logDecision` 的 `strategyIds` 可看是谁执行（classic ids + yuanshi 或仅 yuanshi）。
