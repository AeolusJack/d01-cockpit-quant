# 模型注册表与一键接入（MODEL-ACTIVATION）

> 任务：task-47。范围：把「隔离训练中的模型 / 训练好的模型」列出来，并允许用户点「用于实盘」「用于模拟盘」直接切换；训练与实盘/模拟盘隔离。
>
> 代码：`packages/d01-quant/quant/models/**`、`packages/d01-quant/index.js`（路由与依赖接线）、`packages/cockpit/client.js`（元始页「模型与接入」区）、根 `client.js`（生成物）、`tests/yuanxi-model-*.test.mjs`、`tests/yuanxi-ui.test.mjs`。
>
> 开发/测试**没有**触碰默认 state / 正在运行的实盘 loop（旧 full pid 40192）/ 默认 deploy / 会话，也没有真实执行任何 live 切换；所有测试用临时 `D01_STATE_DIR` 目录 + mock session/positions + 假 live 脚本（node `.mjs` 顶替 `live.py`，无网络、无 torch、无下单）。

## 1. 一句话流程

```
隔离训练产物（macro models/*.json + *.pt；fullmarket research/*report*.json + *_ckpt.pt）
        │  扫描 / import（校验 sha256、字段、featureContract；复制或只读引用）
        ▼
受控注册表 state/yuanxi/model-registry/{registry.json, imports/, training/, audit.jsonl}
        │
        ├─ 训练中：run/progress（macro） + 手动登记的外部 training job（只展示，不自动激活）
        │
        └─ 已训练/隔离模型：GET /d01/api/yuanxi/models → 元始页「模型与接入」→ 点「用于实盘 / 用于模拟盘」
                                  │
                                  ▼
             POST /d01/api/yuanxi/models/activate {version, target, confirm:true, flatten?, controlMode?}
               预检 → 记录 previous → 停会话/旧 loop → [flatten] → 部署 → 写 config → 起新 loop → 起会话 → 校验
               失败 → 自动回滚 deploy/config/loop/session；成功 → 写 lastActivation + audit/execution
```

**训练本身永远不激活、不改 deploy、不改 config、不改 trading.mode。** 只有显式调用 `activate`/`rollback` 并 `confirm:true` 才会切换。

## 2. 当前支持哪些模型（真实状态，2026-12-18 19:00 本地）

| 来源 | 版本示例 | 可切模拟盘 | 可切实盘 | 说明 |
|---|---|---|---|---|
| 旧 macro 4 币（`state/yuanxi/macro/models/*.json` + `.pt`） | `ys-macro-20261218-081830`（当前 active）、`ys-macro-20261217-191405`、`ys-macro-ft-*` | ✅（当前 live.py 存在时） | ✅ + live gate | 通过 `deployMacro` 写 deploy，`startLiveMacro` 起旧 `live.py`；`universe` = 模型 symbols（旧 4 币 = BTC/ETH/SOL/BNB） |
| 全市场 v2（`fullmarket_report.json`，`model=fullmarket`，172 标的） | `ys-macro-fullmarket-20261218-102343` | ✅（`live.py` + `refresh.py` + 种子数据 + ckpt 全在时） | ✅ + live gate | 写 `deploy.modelFamily='fullmarket'`、`symbols` 172、`modelFamily/liveLoop='fullmarket'`；起 `fullmarket/live.py --loop --refresh-cmd ...` |
| 全市场 v3（`model=fullmarket_v3`，`featureContract=all`） | `ys-macro-v3_all-20261218-104323`（evidenceDim=73）、`ys-macro-v3_noev-*`（evidenceDim=0）、`ys-macro-v3smoke-*` | ❌ 明确原因 | ❌ | 当前 `fullmarket/live.py` 只加载 v2 ckpt，没有 `live_v3.py` → 拒绝，不假切；`evidenceDim=0` 的 ALL 也拒绝 |
| 试跑（smoke） | `ys-macro-fmsmoke-*`（43 标的）、`ys-macro-v3smoke-*` | ❌ | ❌ | `smoke=true` 仅展示；全市场要求 172 symbols |
| 受控注册表导入（`import` / `register` 产物） | 任意合法版本 | 按导入元数据判定 | 按导入元数据判定 | 复制到 `imports/<version>/` 后校验记录 sha256；文件被替换 → `state=failed` 拒绝接入 |

判定逻辑（`catalog.mjs` 的 `finalizeEntry`，`activation.mjs` 还会独立重探一次）：

- `ready`：checkpoint 存在且可读，`threshold ∈ [0, 0.5]`，`symbols` 非空且 ≤300。
- `family=macro`：`live.py`（`YUANSHI_MACRO_LIVE` 或 sibling `Project-YUANSHI/tools/yuanshi_macro/live.py`）存在。
- `family=fullmarket` 且 v2：`symbols ≥ 172`、非 smoke、`fullmarketCapabilities().ok`：
  - `fullmarket/live.py` 存在；
  - `fullmarket/refresh.py` 存在（或显式 `D01_FULLMARKET_REFRESH_CMD`）；
  - 种子数据 `fullmarket-data/{bars, universe.json, market_context.npz}` 齐全；
  - `--data-dir` 指向 `fullmarket-live-data`（首次 refresh 会从种子复制并重建 context）。
- v3/ALL：`featureContract.name === 'all'`、`evidenceDim > 0`、非 smoke、`live_v3.py` 存在（当前不存在 → 拒绝）。
- live 额外要求（`contracts.mjs: liveTradingReadiness`）：`trading.liveEnabled === true`、所选 venue 的实盘 key 完整、`okx.simulated === false`（或 binance `testnet === false`）。**activate 不会替你打开 liveEnabled/切换模拟环境**；缺任何一项直接拒绝并给出原因。
- 不回退假成功：缺依赖时 `canActivate.paper/live=false`，`reasons` 列出具体缺什么；接口返回 `fullmarket_unavailable` / `live_not_ready` / `model_unavailable`，不写 deploy/不改 config/不停旧 loop。
- **与 task-46 控制的联动（重要）**：task-46 一旦有 `control.mode`（controlActive），provider 会关闭旧的 `autoFallback/fallbackEngine` 回退，改由控制模式自己的回退规则接管。因此 fullmarket 激活在 `controlMode ∈ {model_primary, model_only, shadow_classic}` 时同时写 `yuanxi.control.uncoveredPolicy='flat'`，且 `model_primary` 时写 `control.modelPrimaryFallback='flat'` —— 保证全市场不会在模型无信号时静默回退经典、未覆盖标的也不走经典。显式选 `blend` / `model_primary_classic_aux` / `classic_primary_model_aux` 时保留用户选择的经典角色（不强制 `uncoveredPolicy`）。macro 激活不改 `modelPrimaryFallback` 等既有 control 字段（旧 4 币仍按经典回退）。rollback 会恢复接入前的 control 对象/模式（见 §4.5）。
- **`OUSDT` 覆盖**：真实 172 标的里 `OUSDT` 的 base 只有 1 个字符；`quant/yuanxi/macro.js` 的 `TARGET_SYMBOL_RE` 已由 market-engine-dev 修为 `{1,24}`（原来 `{2,24}` 会把它排除，172→171），`macroTargets` 现在解析 172/172（含 `OUSDT`→base `O`），由 `tests/yuanxi-model-coverage.test.mjs` 钉住。fullmarket 模型执行类模式下仍写 `uncoveredPolicy='flat'` 作为兜底（没有未覆盖标的时无影响）。

## 3. 目录与数据模型

`stateRoot = D01_STATE_DIR`（默认 `~/.dsh/d01-quant`）；下面路径均在 `<stateRoot>/state/` 下：

```
yuanxi/macro/                      现有宏观看板/deploy/live（旧 live.py 与 fullmarket live.py 共用契约）
  deploy.json  report.json  models/*.{json,pt}  run/{run.json,progress.json}  live/{run.json,status.json,forecasts.jsonl,stop.flag}
yuanxi/model-registry/             本次新增的受控目录
  registry.json                    {schemaVersion, models:{<version>: record}, lastActivation}
  imports/<version>/               import(copy:true) 复制进来的 ckpt + report.json/sidecar.json
  training/<jobId>.json            register 登记的训练中/失败任务（外部/隔离训练）
  audit.jsonl                      import/register/activate/rollback 的 begin/failed/rollback/done/rejected 记录
  last-activation.json             由 /rollback 使用的最近一次成功切换快照（在 registry.lastActivation 内，无密钥）
```

注册表记录（`importModel` 写入）主要字段：

```
version, family(macro|fullmarket), modelKind(macro|fullmarket|fullmarket_v3), label,
origin(copy|reference), sourceKind(import|register), ckptPath, reportPath, sidecarPath,
originalCkptPath, originalReportPath, sha256, ckptBytes, importedAt,
symbols[], symbolsCount, threshold, profiles[], profileKeys[], featureSet,
featureContract{name,hash,hashSource,version,inputDim,evidenceDim,featureGroups,allEvidence},
architecture, paramCount, inputDim, universeHash, parent, createdAt,
metrics{test,val,...}, targets, limitations[], smoke, warnings[]
```

全市场隔离产物仍在 `C:\deepseek-harness\fullmarket-state\research\`（默认只读扫描；`D01_FULLMARKET_STATE_DIR` 可覆盖）；种子数据 `C:\deepseek-harness\fullmarket-data`（只读）；live 数据目录 `C:\deepseek-harness\fullmarket-live-data`（refresh.py 写）；任何一项都可用环境变量覆盖（见 §10）。

## 4. HTTP API（均为 `/d01/api` 前缀）

> GET 可在只读实例使用（已加入 `readOnlyViews`）；POST 需要写锁。所有写操作写 `execution` 事件；import/register/activate/rollback 另写 `audit.jsonl`。

### 4.1 `GET /d01/api/yuanxi/models`

只读。返回：

```
{
  ok, generatedAt, active, previous,
  current: {
    version, active, previous, activeModel{...}, previousModel{...},
    deploy{exists,active,version,modelFamily,symbolsCount,threshold,profiles,updatedAt,liveLoop},
    session{status,desired,runId,goals,startedAt,stoppedAt,stopReason,trades,opens},
    loop{alive,pid,kind,modelVersion,target,startedAt,endsAt,ticks,lastTickAt,nextTickAt,lastError},
    positions{count,keys[]},                       // 来自 state/paper.json
    trading{mode,liveEnabled,venue,liveReady,armed,keysReady,simulated,reasons[]},
    engine, controlMode, effectiveControlMode, universeCount, config{...}
  },
  models: [ entry, ... ], catalog: 同 models,        // active/previous 排前
  training: [ {id, kind, label, state, running, progress{epoch,totalEpochs,percent,loss,valAcc,etaSec,...}, note, switchable:false, canActivate:false, ...} ],
  registry: { dir, importsDir, trainingDir, importedCount, lastActivation },
  sources: { macro{modelsDir,deploy,report}, fullmarket{...}, registry },
  capabilities: { macro{ok,livePy}, fullmarket{ok,reasons,livePy,refreshPy,refreshCmd,liveDataDir,seedDataDir,refresh{ok,latestClosedTs,latestBarTs,boundaryTs,elapsedSec,errors,fatal,tailKind,tailSymbols}}, v3{ok,reasons}, targets{paper,live} },
  limitations: [ ... ]
}
```

entry 关键字段：`version, family, modelKind, label, state(ready|archived|failed), ready, active, previous, symbols[], symbolsCount, threshold, profiles[], featureSet, featureContract{name,hash,evidenceDim,inputDim,groups,...}, metrics{test{accuracy,netMean,highConfAccuracy,highConfCoverage,...},val,...}, ckptPath, ckptBytes, reportPath, source{kind,dir,path,sha256,origin,...}, smoke, imported, canActivate{paper{ok,reasons[]},live{ok,reasons[]}}, unavailableReasons, error`。

### 4.2 `POST /d01/api/yuanxi/models/import`

把隔离 checkpoint + report/sidecar 收入受控目录（**不激活**）。

```jsonc
{
  "version": "ys-macro-fullmarket-20261218-102343",  // 只传 version：从已扫描隔离产物导入
  // 或显式路径（都支持）：
  "reportPath": "C:\\deepseek-harness\\fullmarket-state\\research\\fullmarket_report.json",
  "sidecarPath": "C:\\Users\\...\\state\\yuanxi\\macro\\models\\ys-macro-20261218-081830.json",
  "ckptPath": "...pt",
  "sha256": "<可选：期望 ckpt sha256；不匹配拒绝>",
  "copy": true,          // 默认 true：复制到 imports/<version>/；false = 只读引用
  "overwrite": false,    // 同 version 已存在且 sha 不同：默认 already_registered；true 才替换
  "label": "可选展示名"
}
```

校验：JSON 可解析、`version` 合法（`[A-Za-z0-9][A-Za-z0-9._-]{0,119}`，拒绝路径穿越）、`version` 与产物一致、`model` 为 `fullmarket|fullmarket_v3`、`featureSet` 存在、`featureContract ∈ {all,market,full,base}`（`all` 必须有 `features.evidenceFeatureDim` 数字 + `evidenceFeatures` 数组）、`features.assetFeatures/marketFeatures` 列表存在、macro `featureSet ∈ {full,base,full-no-cn}`、ckpt 存在/可读/size>1KB 且 ≤2GB、sha256 匹配（如给）；macro sidecar 有非法 threshold 拒绝。ckpt 缺失、报告 `ok=false`、peer 字段缺失等都会给 `{ok:false, code, error}` 并写 rejected 审计。成功返回 `{ok, version, family, modelKind, sha256, copied, origin, ckptPath, reportPath, sidecarPath, warnings, model, already_registered?}`。

复制后注册表记录 sha256；之后每次 catalog 读取都重算（按 mtime/size 缓存）并比对：文件被替换/截断 → `ready:false, state:'failed', error:'…sha256…'`，不可接入。

### 4.3 `POST /d01/api/yuanxi/models/register`

两种用途：

1) **登记训练中/失败任务**（只展示，绝不自动激活）：

```jsonc
{ "id": "fm-v3-train", "label": "全市场 v3 训练（外部）", "family": "fullmarket", "version": "ys-macro-v3-20261218-120000",
  "status": "training",         // training|queued|running|failed|error|stopped|paused
  "progress": {"epoch": 4, "totalEpochs": 30, "loss": 0.43, "valAcc": 0.512}, "note": "..." }
```

更新同一 `id` 可改 `status`（如 `failed` + `error`）；`{id, remove:true}`（或 `status:'archived'`）删除登记。不会创建模型、不会改 deploy。

2) **登记训练好的外部产物**：`{status:'ready'|'trained', version?, reportPath/sidecarPath/ckptPath, ...}` → 走 `importModel` 同样的校验与复制；`version` 可指向已扫描隔离产物；若只有 `version` 且找不到产物 → `artifact_required`（不创建空壳模型）。

### 4.4 `POST /d01/api/yuanxi/models/activate`

```jsonc
{
  "version": "ys-macro-fullmarket-20261218-102343",
  "target": "paper",             // paper | live
  "confirm": true,               // 必须严格 true
  "flatten": false,              // 有持仓且 target=live（或 live→paper）时必须 true
  "controlMode": "model_primary",// 可选：classic_only|model_only|model_primary|model_primary_classic_aux|classic_primary_model_aux|blend|shadow_model|shadow_classic；缺省沿用已配置 controlMode，否则 model_primary
  "goals": {"profitPct": 3, "lossPct": 2, "hours": 168, "maxTrades": 40}, // 可选；缺省：paper=startGoals + hours=max(startGoals.hours, days*24)，live=startGoals
  "days": 7                       // 可选 1..30，loop 运行天数（默认 7）
}
```

**执行顺序**（全部在 `activation.mjs`；写操作只通过 `deps`）：

1. 预检：target/version/confirm/controlMode → 建目录 → `unknown_model` / `model_not_ready` / 目标不可用（含 fullmarket/v3/macro-live 独立重探）→ 当前 session/positions/loop/deploy 快照 → 持仓安全判定。
2. 记录 `previous = {version, target, config 快照（不含密钥）, deploy 原文, session, loop, positions, days}`。
3. **写 audit `begin` + execution `activate-begin`**（在任何变更之前）。
4. `stopSession`（若 running；只停会话，**不平仓**）→ 校验 status 已 stopped。
5. 停旧 loop（哪个 family 都停；`stop.flag` → 等待 pid 退出；超时/仍存活 → `stop_loop_failed`，不会出现双 loop）。
6. `flatten:true` 且有持仓：`flattenPositions` → 现有 `closePaper(['all'], 'model-activation')`：paper 持仓在纸面账本平；实盘时走现有 reduceOnly 市价单（`submitProposal` → `venue.marketOrder` → 成交结算）；随后轮询 `recoverExecution()`（最多 `D01_MODEL_ACTIVATION_FLATTEN_WAIT_MS`，默认 10s），并再读 `positions`：仍有剩余 → `flatten_incomplete`，**在 deploy/config 变更前中止并回滚**。
7. 部署：macro → `deployMacro({version, startLive:false})`，随后由 `deps.writeDeploy` 写一份**清洗过的 macro deploy**（删除从上一份 fullmarket deploy 继承来的 `symbols/universe/symbolsCount/modelKind/model/modelFamily/model/featureSet/featureContract/ckptPath/dataDir/refreshCmd/target/liveLoop/...`，设 `modelFamily:'macro', liveLoop:'macro'`、保留 `modelPath`/`profiles/threshold`）——否则 `deployMacro` 的“保留未知字段”会把 172 symbols / fullmarket 标记带到 4 币模型上，`macroTargets` 会误以为覆盖 172。fullmarket → `deployFullmarketModel` 写 deploy（`active:true, version, modelFamily:'fullmarket', modelKind, symbols[172], universe[172], symbolsCount, threshold, profiles, featureSet, featureContract, liveLoop:'fullmarket', dataDir, refreshCmd, target, days, source:'model-activation'`；`live.py` 首次 tick 会用自身 `build_deploy` 重写同版本/同 symbols 的 deploy）。
8. 写 config（`saveConfig`，deep-merge）：
   - `universe = entry.symbols`（172 / 4；≤300）；
   - `yuanxi.enabled=true`（当前 provider 需要）、`engine='macro'`、`mode='primary'`、`horizonBars=1`、`timeframe` 优先沿用当前（若在模型 profiles 中），否则模型 `profiles[0]`；
   - `yuanxi.controlMode=<mode>`，并写 `yuanxi.control={...当前/恢复的 control, mode:<mode>}`（`saveConfig` 会按 task-46 `toStoredControlConfig` 归一化）；默认 `model_primary`；fullmarket 的模型执行类模式另写 `control.uncoveredPolicy='flat'`，`model_primary` 再写 `control.modelPrimaryFallback='flat'`（见 §2 联动）；
   - `autoFallback/fallbackEngine/stalePolicy`：fullmarket → `false / 'flat' / 'flatten'`（不静默回退经典）；macro → 沿用当前 `autoFallback/fallbackEngine/stalePolicy`（旧 4 币行为保持）；
   - `trading.mode = target`，`liveEnabled = (target==='live')` —— **paper 会显式把 liveEnabled 置 false**；live 要求原本已 `liveEnabled=true`（预检已保证）。
9. 启动 loop：macro → `startLiveMacro`（`run.json` 重写 `loopKind/modelFamily/modelVersion`，避免残留旧 fullmarket 标记）；fullmarket → 新 `startFullmarketLoop` spawn `python live.py --loop --state-dir <root> --ckpt <ckpt> --data-dir <live-data> --refresh-cmd "<refresh cmd>" --days N --interval 30 --grace 180 --device auto [--threshold T]`，写 `live/run.json`（`loopKind:'fullmarket', target, modelVersion, refreshCmd, dataDir`）；启动窗口内退出 → `fullmarket_loop_exited`（带 stderr 尾）。
   - **不要传 `--macro-state-dir`**（collector-dev 实测确认）：live.py 默认 `fullmarket-state`，dataset 读 `fullmarket-state\cache\*.json`；若传 `fullmarket-state\cache` 会找 `cache\cache` → macro 缓存缺失（highConf=0）。`startFullmarketLoop` 的 args 故意不含该 flag（`tests/yuanxi-model-loop.test.mjs` 钉住）。只传 `--data-dir <fullmarket-live-data>`（与 refresh 的 `--out-dir` 同一目录，不是 seed），refresh 用 `--out-dir` + `--seed-dir`，都不传 `--at`。collector 用本启动参数在 replay dir 实测：`ok=true, slot=08:00Z, forecasts=688, highConf=124, long=204, short=484, errors=[]`。
10. 启动会话：复用 `POST /start` 的关键逻辑（`resetReconcile` → `capitalPlan` → 可初始化时 `resetPaperState` → `equityNow` → `startSession` → live 时异步 `okxApplySettings/applySettings` → `captureSession` → `logEvent`）。paper 初始资金沿用当前 `capital` 设置；实盘用现有 venue capital；`goals` 见上。
11. 校验（`waitFor` 最多 8s）：session running；`trading.mode===target`；`liveEnabled===(target==='live')`；`yuanxi.engine==='macro'`；`deploy.active && deploy.version===version`；loop alive 且 pid 为刚启动的 pid；`universe` 包含全部模型 symbols；`controlMode` 生效；live 再跑一次 live gate。
12. 成功：写 `lastActivation`（含 previous 快照，**不含密钥**）、audit `done`、execution `activate` ok，返回 `{ok:true, version, target, loop{pid,kind,...}, session{runId,status,goals}, goals, days, timeframe, trading, autoFallback, fallbackEngine, stalePolicy, verification, steps, warnings, flattened, keptPositions, rollbackAvailable, rollbackTarget, previousVersion, previousTarget, ...}`。

**前置拒绝（零变更）**：`bad_target`、`bad_version`、`confirm_required`、`bad_control_mode`、`unknown_model`、`model_not_ready`、`live_not_ready`、`model_unavailable`、`fullmarket_unavailable`、`macro_loop_unavailable`、`positions_require_flatten`、`live_positions_require_flatten`、`ckpt_missing`、`state_root_required`。拒绝只写一条 rejected 审计 + warn execution 事件，不调用任何 session/loop/deploy/config 依赖。

**执行失败（自动回滚）**：`stop_session_failed`、`stop_loop_failed`、`flatten_failed`、`flatten_incomplete`、`deploy_failed`、`config_unavailable`、`config_write_failed`、`loop_start_failed`、`fullmarket_loop_exited`、`session_start_failed`、`verification_failed` 等 → `performRollback`：
- 停当前 loop（含刚起的新 loop）；
- `restoreDeploy`：上一份 deploy 原文写回；没有上一份 → `{active:false}`；
- `saveConfig(restoreConfigPatch)`：恢复 universe / yuanxi（enabled, engine, mode, timeframe, horizonBars, autoFallback, fallbackEngine, stalePolicy, controlMode, control 对象）/ trading.mode / trading.liveEnabled；`controlMode` 不存在时写 `''`（task-46 约定），`control.mode` 还原为旧值/`''`；
- 若上一 loop 原本活着：用上一版本 entry 重启（macro/fullmarket 各自路径）；若上一 session 原本 running：以旧 goals 重启会话（新 runId，标记 `restored`）；
- 校验回滚后 deploy/config/loop/session；全部写入 `audit` 的 `failed` + `rollback` 与 execution 的 `activate:error` + `rollback:ok|error`；
- 返回 `{ok:false, code, error, rolledBack:true|false, rollback:{ok, errors[], restored{deploy,config,loop,session}, verified{...}, actions[]}, previousVersion, steps, details}`。
- 回滚本身失败（例如旧 loop 重启失败）→ `rolledBack:false`、`rollback.errors` 明确；不会谎报成功。注意：已平掉的持仓无法由回滚恢复（回滚只恢复配置/部署/loop/会话）。
- 失败不会覆盖上一次成功的 `lastActivation`。

安全规则（后端硬约束，不依赖 UI）：
- `confirm` 必须严格 `true`（`'yes'`/`1` 不算）。
- live：`liveEnabled=true` + keys + `simulated=false`；activate 不会打开 liveEnabled，也不会把 simulated 改成 false。
- 只要 D-01 记录有持仓：`target=live` 必须 `flatten:true`，否则 `positions_require_flatten` 拒绝（零变更）；`target=paper` 且当前 armed live（`trading.mode=live` 且 live gate 通过）也必须 `flatten:true`，否则 `live_positions_require_flatten` 拒绝——避免真实仓位留在交易所却不再由实盘逻辑管理。
- paper → paper 的 paper 持仓：`flatten:false` 保留（返回 `keptPositions` + warning），`flatten:true` 先平。
- 只检查 D-01 `state/paper.json` 的 `positions`（含其记录的真实仓位）；**交易所里手动开的仓位不在检查范围**。

### 4.5 `POST /d01/api/yuanxi/models/rollback`

```jsonc
{ "confirm": true, "flatten": false, "target": "paper", "version": "可选：显式目标版本", "controlMode": "可选", "goals": {...}, "days": 7 }
```

- 默认目标：`registry.lastActivation.previousVersion` + `previousTarget`（最近一次成功切换前的版本与目标）；无上一版本 → `no_previous_version`，零变更。
- 复用 `activateModel`（`rollback:true`）：同样预检、确认、持仓 flatten、停旧 loop/会话、部署、起 loop/会话、校验、失败回滚。
- **恢复旧模型行为配置**：当回滚的是最近一次成功切换（`last.version === 当前 deploy.version` 且 `last.previousVersion === 目标版本`）时，把 `last.previous.config` 中的 `autoFallback / fallbackEngine / timeframe / stalePolicy` 还原（例如 fullmarket → 旧 4 币 macro 重新得到 `autoFallback=true, fallbackEngine='rules'`），同时 `universe=旧模型 symbols`、`trading.mode=上一目标`。**control 对象与 controlMode 也恢复为接入前的值**：旧 4 币 legacy 配置为 `control.mode=''`/`controlMode=''`（回到 `mode=primary` + `autoFallback` 仲裁）；若上一版本本身是 fullmarket 且 `control.mode='model_primary'` + flat 安全默认，则恢复它。回滚请求显式带 `controlMode` 时以请求为准；返回的 `controlMode` 在 legacy 恢复时为 `null`、`controlModeSource='restored-legacy'`。
- 成功后 `lastActivation.previousVersion` 变成刚离开的版本（可再次 rollback 切回，形成 toggle）。
- 旧 macro 的部署/回退（`POST yuanxi/macro/deploy {version}`、旧模型卡的「部署/回退到此版本」）**保持原样**；本接口不改变旧 deploy 端点语义。

## 5. UI：元始页「模型与接入」区（`packages/cockpit/client.js`）

位置：旧「模型版本」卡之后、训练作业卡之前；旧「模型版本」卡及其旧 macro「部署/回退到此版本」按钮保留。不触碰 task-46 的设置区（`packages/d01-quant/client.js` 的「经典 × 模型 协同控制」）。

- **当前接入**：当前模型/未接入、会话（running/runId）、推理 loop（alive/pid/kind）、交易模式（paper/live + liveEnabled，armed 时警示色）、controlMode、universe 数量、当前持仓数；live 条件未满足时列出原因；有 previous 时显示「回滚到上一版本」。
- **训练中**：job 标签、状态徽标、version、family、epoch/total、loss、val acc、ETA、百分比进度条、note/error；空态明确「训练在隔离区运行，不会自动修改 deploy 或实盘；完成后出现在下方」；「何时可切」提示。
- **已训练 / 隔离模型**：version、label、state 徽标（active/current、previous、ready、archived、failed）、family、imported/smoke、「契约 market/all · ev N」、symbols 数、阈值、featureSet、test 指标（acc / hc acc@coverage / net）、来源目录 + report/ckpt 路径、大小、sha256 前缀、`copied`；不可用原因分别以「模拟盘不可用：…」「实盘不可用：…」显示。
- 每个模型都有 **「用于实盘」** 和 **「用于模拟盘」** 按钮（active 也保留，可切目标）；目标不可用/有动作在飞时 disabled，`title` 带原因。
- 回滚：`modelOpenConfirm(entry,'...', 'rollback')` 打开同一确认弹窗；目标版本/目标取 `previous` 与 `lastActivation.previousTarget`；**若用户没有在弹窗里改控制模式，请求体不带 `controlMode`**，由服务端恢复接入前的 control 对象/模式（旧 4 币回到 legacy）；改了才显式发送。`flatten` 规则与普通激活一致（回滚目标为 live 或当前 armed live 且有持仓 → 锁定勾选）。
- 点按钮 → **确认弹窗**：
  - 标题（用于实盘/用于模拟盘/回滚）、目标模型与目标；live 显示黄色「实盘风险」块（真实资金、需要 liveEnabled/keys/simulated=false、不会替你开实盘）；paper 显示「不需要密钥；trading.mode=paper、liveEnabled=false」；回滚显示恢复旧配置的说明；
  - 当前持仓：数量 + key 列表；有持仓且目标 live（或 armed live 切 paper）→ 平仓勾选框**默认勾选且锁定**、提示必须先平仓；paper 持仓 → 可留（默认不勾）可平；无持仓 → 明确提示（交易所手动仓位不在检查范围）；
  - **控制模式**下拉（8 种）；默认取当前 `effectiveControlMode`（或 `model_primary`）；切模式会即时更新步骤文案与提交的 `controlMode`；
  - 「确认后将执行」步骤列表：停会话/旧 loop、平仓（或保留）、写 deploy、写 config（engine/controlMode/universe/trading.mode/liveEnabled/安全默认）、起 loop、起会话并校验、失败回滚；
  - 取消 / 确认执行；提交中显示「切换中…」并禁用；失败在弹窗内显示 API 错误（含 reasons），弹窗保留；成功后关闭、显示「已接入 … → 模拟盘/实盘 · pid … · N 条提示」，并立即重拉目录 + 元始 status。
- 轮询：独立 `setTimeout`（热：loop alive / session running / 训练中 → 5s；空闲 12s），仅元始视图激活，离开清理；失败显示「模型目录读取失败」并保留上一份成功目录（不白屏）。与训练室的 3s/10s 区分。
- 中英：`cockpit.yuanxi.access.*` 同时写入 ZH/EN 内联字典（`client.js` 重建后含新 UI；`bundle-client.mjs --check` 通过）。

## 6. 给 lead 的联调 / 切换步骤（不会自动执行）

> 默认实盘/旧 loop 正在运行；下面是**人工确认后**才执行的操作。建议先 paper 验证 1 个 tick，再考虑 live。不要直接在对实盘有持仓时跳过 flatten。

1. 先看目录（只读）：
   ```powershell
   Invoke-RestMethod http://127.0.0.1:<dsh端口>/d01/api/yuanxi/models | ConvertTo-Json -Depth 6
   ```
   确认目标版本 `ready=true`、`canActivate.paper.ok=true`、`canActivate.live.ok=true`（live 还要求 `current.trading.liveEnabled=true` 且 `liveReady=true`）；全市场看 `capabilities.fullmarket.ok=true`（refresh.py/live.py/种子均在）。
2. 导入（可选；不导入也能直接对扫描到的隔离产物 activate）：
   ```powershell
   Invoke-RestMethod -Method Post -ContentType 'application/json' -Body '{"version":"ys-macro-fullmarket-20261218-102343"}' http://127.0.0.1:<dsh端口>/d01/api/yuanxi/models/import
   ```
3. 先切模拟盘（无持仓时 `flatten` 可省略/false）：
   ```powershell
   Invoke-RestMethod -Method Post -ContentType 'application/json' -Body '{"version":"ys-macro-fullmarket-20261218-102343","target":"paper","confirm":true,"flatten":false,"controlMode":"model_primary"}' http://127.0.0.1:<dsh端口>/d01/api/yuanxi/models/activate
   ```
   或 UI：元始 → 模型与接入 → 目标行「用于模拟盘」→ 确认弹窗 → 确认执行。期望返回 `ok:true`、`verification.ok:true`、`loop.kind='fullmarket'`、`universeCount=172`、`previousVersion='ys-macro-20261218-081830'`（或当时 active）。
4. 等 1 个 4h 边界 + grace 后检查：`GET /d01/api/yuanxi/status` 的 `engine=macro`、`macro` 预测/覆盖 172；`GET /d01/api/yuanxi/models` 的 `current.loop.alive=true`、`current.session.status='running'`、`current.deploy.symbolsCount=172`、`capabilities.fullmarket.refresh`（task-48 的 `refresh_status.json` 摘要：`ok`、`latestClosedTs`（=B−1h 已收盘）、`latestBarTs`（含 ts=B 的 tail）、`tailKind='in_progress'`、`errors`/`fatal`；只读监控，不阻塞激活）；`live/status.json` 的 `lastError`/`ticks`；`live/forecasts.jsonl` 是否有 172 行。refresh.py 在边界后由 loop 调 `--once`（`fullmarket-live-data` 首次自动从 `fullmarket-data` 种子复制+重建 context；实测边界刷新 ~28–34s、幂等同小时重跑 ~8s；`--at` 回放请用独立目录如 `fullmarket-live-replay`，不要对 live out 用过去的 `--at`）。
5. 切实盘（**有持仓时** `flatten:true` 必填；先确认要平掉哪些持仓；实盘需要 `trading.liveEnabled=true` + 完整 OKX 实盘 keys + `okx.simulated=false`；activate 不会替你打开 liveEnabled）：
   ```powershell
   Invoke-RestMethod -Method Post -ContentType 'application/json' -Body '{"version":"ys-macro-fullmarket-20261218-102343","target":"live","confirm":true,"flatten":true,"controlMode":"model_primary"}' http://127.0.0.1:<dsh端口>/d01/api/yuanxi/models/activate
   ```
   UI 上 live 弹窗会显示风险块与锁定勾选的平仓项。返回 `ok:true` 后核对 `current.trading.mode='live'`、`deploy.symbolsCount=172`、`loop.pid` 为新进程、旧 loop pid 已退出、持仓已平（`current.positions.count=0`）。
6. 回滚：
   ```powershell
   Invoke-RestMethod -Method Post -ContentType 'application/json' -Body '{"confirm":true,"flatten":false}' http://127.0.0.1:<dsh端口>/d01/api/yuanxi/models/rollback
   ```
   或 UI「回滚到上一版本」。确认 `current.deploy.version` 回到旧版本、旧 loop/session 重新运行、旧 4 币的 autoFallback/fallbackEngine/timeframe 已恢复。
7. 失败时：接口返回 `{ok:false, code, reason, rolledBack, rollback:{errors,...}}`；先看 `state/yuanxi/model-registry/audit.jsonl` 的 `failed`/`rollback` 与 execution 事件；若 `rolledBack:false`（如旧 loop 无法重启）会明确列出，需人工恢复（重新 `POST yuanxi/macro/live/start` 或再次 activate）。

建议顺序：先 `ys-macro-fullmarket-20261218-102343` paper（等一个边界看 forecasts 172 行）→ 再 live；v3 等 `live_v3.py`/证据维度>0 的正式 ckpt 就绪后再接入；旧 4 币可用 `ys-macro-20261218-081830` 做安全回退目标。默认实盘 1.0.61（pid 40192、AMZN 0.03@260.18、强平 237.256、约 5.97U）在这些操作执行前不会被动到。

## 7. 测试与验证

```powershell
# 用 DSH 自带 node（PATH 里可能没有 node）
$node = 'C:\Users\peng\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
& $node --test tests/yuanxi-model-registry.test.mjs tests/yuanxi-model-activation.test.mjs tests/yuanxi-model-loop.test.mjs tests/yuanxi-model-integration.test.mjs tests/yuanxi-model-coverage.test.mjs tests/yuanxi-model-config-compat.test.mjs tests/yuanxi-model-api.test.mjs tests/yuanxi-ui.test.mjs
& $node scripts/bundle-client.mjs --check
& $node --check client.js
```

- `tests/model-fixtures.mjs`：临时 state + 隔离 fullmarket 报告/ckpt（v2 172、v3 all/noev/smoke、fmsmoke 43）+ 假 `live.py`/`refresh.py`/种子；不碰默认 state/真实脚本。
- `tests/yuanxi-model-registry.test.mjs`：catalog 聚合（macro 4 + fullmarket 5 + 训练 + active/deploy/session/loop）、paper/live 目标判定、缺 refresh/live/种子/宏观 live 的不可用原因、import 校验（sha256/version/featureContract/ckpt/路径穿越/copy vs reference/overwrite/tamper/已存在）、register（外部训练中/失败/移除/ready 需产物/产物导入）、训练中/失败/完成态、previous、import 不激活不改 deploy。
- `tests/yuanxi-model-activation.test.mjs`：paper 全流程顺序（stop session → stop loop → deploy → config → start loop → start session → verify）、controlMode/goals/days、paper 持仓留/平、live gate 四类拒绝（零变更）、live 有持仓未 flatten 拒绝、`confirm+flatten` 全流程、live→paper 持仓要求 flatten、失败回滚矩阵（deploy/startLoop/startSession 失败）、flatten 失败/未平完回滚、旧 loop 重启失败 `rolledBack:false`、旧 session 未运行场景、旧 4 币兼容、v3/smoke/fmsmoke 拒绝、缺 refresh 拒绝、预检拒绝、`rollbackModel`（恢复旧配置、toggle、需 confirm、target live 仍过 gate）。
- `tests/yuanxi-model-loop.test.mjs`：真实 deploy 文件写入/恢复、真实 spawn 假 `.mjs` live 脚本（fullmarket/macro 启停、stop.flag 清理、启动即退出 → `fullmarket_loop_exited` + stderr 尾、缺依赖不 spawn）、env 路径覆盖、refresh 参数不用 `--at`、`refresh_status.json` 只读监控摘要（ok/latestClosedTs/latestBarTs/tail/errors/fatal，不改变激活 gate）。
- 实测与 collector-dev 对齐：`refreshCmd` 精确为 `python refresh.py --once --out-dir C:\deepseek-harness\fullmarket-live-data --seed-dir C:\deepseek-harness\fullmarket-data --json`（无 `--data-dir`、无 `--at`）；live.py `--data-dir C:\deepseek-harness\fullmarket-live-data`；当前 `fullmarket-live-data/refresh_status.json`：`ok=true`，latestClosed/latestBar/tail 符合边界语义，`fullmarketCapabilities().ok=true`、`refresh.ok=true`。
- `tests/yuanxi-model-integration.test.mjs`：真实文件 + 真实 fake loop 进程 + 真实 `deployMacro`/`deployFullmarketModel`/`startModelLoop`/`stopModelLoop`：旧 macro loop → fullmarket paper → rollback；session 启动失败 → 自动回滚停新 loop/恢复旧 macro loop/deploy/config；fullmarket loop → rollback 旧 macro。
- `tests/yuanxi-model-coverage.test.mjs`：fullmarket deploy 的 172 symbols（含 OUSDT）经 `macroTargets` 全部成为 covered target（防止 172→171 回退）。
- `tests/yuanxi-model-config-compat.test.mjs`：用**真实 `quant/config.js saveConfig`**（task-46 归一化）在临时 `D01_STATE_DIR` 验证：fullmarket 激活 patch 落盘后 `controlModeOf`=`model_primary`、`modelPrimaryFallback=flat`、`uncoveredPolicy=flat`；直接切旧 macro 得 `classic` fallback；`restoreConfigPatch` 对旧 legacy 快照清成 legacy、对上一份 fullmarket 快照保留 nested `model_primary` + flat 安全字段；paper 显式关闭 liveEnabled、live 只切 mode/liveEnabled 且不碰密钥。
- `tests/yuanxi-model-api.test.mjs`：index 路由/只读白名单/严格 confirm+flatten/依赖接线/模块只读边界/安全规则源码/UI 源码与双语键/根 bundle 最新/文档键。
- `tests/yuanxi-ui.test.mjs`：新增 7 个渲染用例（列表/训练中/active/原因/按钮 disabled、paper 确认弹窗与 controlMode 提交、live 风险+平仓锁定+实盘→模拟盘、paper 持仓可留可平、回滚弹窗+rollback POST、空态/读取失败/计时器清理/5s 热轮询、API 失败保留弹窗）；旧 33 个用例保持通过（共 40）。
- 以上均无真实网络、无真实 OKX、无真实 live 切换；默认 state/loop 未被测试触碰。`bundle-client.mjs --check` up to date。
- **本次结果（2026-12-18 19:05 本地）**：模型相关测试 **100/100 通过**（registry 11、activation 24、loop 8、integration 4、coverage 1、config-compat 4、api 8、ui 40 = 旧 33 + 新 7）；全量 `node --test "tests/*.test.mjs"`：**581 tests / 580 pass / 1 fail**，唯一失败为既有的 `inspectBundle rejects a bundle containing a symlink`（Windows `EPERM: symlink` 创建失败，非本次改动）；`bundle-client --check` up to date；`node --check client.js` / `packages/d01-quant/index.js` 通过。真实只读 catalog（默认 state/config 只读、未执行 activate）：active `ys-macro-20261218-081830`、loop 40192 alive、session 47df0075 running、live armed、持仓 AMZNUSDT×1；`ys-macro-fullmarket-20261218-102343` paper=true/live=true；`fullmarketCapabilities().ok=true`、`refresh.ok=true`（`fullmarket-live-data/refresh_status.json`）；v3 系列因缺 `live_v3.py` 仍被阻断。默认 state 下未创建 `model-registry/`，默认 deploy 未变。

## 8. 已知限制 / 未做

- **v3 全证据模型不接入**：当前仓库没有 `live_v3.py`（`live.py` 只加载 v2 `FullMarketNet` ckpt），且 v3_noev/v3smoke 的 `evidenceFeatureDim=0`；接口明确阻断。将来有 v3 live 脚本时，用 `D01_FULLMARKET_V3_LIVE_PY` 指向它并让 v3 ckpt 具备 `evidenceDim>0` + `featureContract=all` 即可走同一激活路径（`activation.mjs` 已按 `v3Capabilities` 判定；`loops.mjs` 的 v3 启动分支尚未实现，需要补 `startV3Loop`——当前只展示/拒绝，绝不假切）。
- **全市场 live loop 无自动重启/守护**：fail 后不会自动换回旧模型或经典；`autoFallback=false` + `stalePolicy=flatten` 的安全默认让 D-01 不再开新仓；需要人工重 activate/rollback。loop 状态可在 `GET yuanxi/models` 的 `current.loop` / `live/status.json` 看到。
- **全市场 loop 的 warmup/首 tick**：`live.py --loop` 需等边界 + grace；`refresh.py --once` 首次会从 `fullmarket-data` 复制 172 bars + 重建 `market_context.npz`（由 task-48 保证，可能耗时）；`liveDataDir` 在首次前可能不存在（capabilities 以种子就绪为准）。refresh 失败时旧的 universe/context 保留，live 可能报 slot not in grid；不会伪造数据。
- **旧 macro 4 币的 `universe` 会被设成 4 个币**（按“universe=模型 symbols”）；切回旧 4 币会恢复旧 baseline/active 的 4 币池，而不是原来的 19 币池。若想保留 19 币经典池，请用 rollback 或手动改回 universe；不覆盖其他配置字段。
- **直接切到旧 macro（非 rollback）会恢复旧 4 币行为默认**：`autoFallback=true`、`fallbackEngine='rules'`，并在默认 `model_primary` 下写 `control.modelPrimaryFallback='classic'`、`control.uncoveredPolicy='classic'`（经典回退；要严格纯模型用 `controlMode:'model_only'`）；同时清洗上一份 fullmarket deploy 的残留字段（见 §4.4 步骤 7）。rollback 则按快照恢复接入前的精确配置（可能是 legacy `control.mode=''` 或上一次的 model_primary/flat）。
- **rollback 的 `controlMode` 语义**：`restoreConfig` 只在“回滚的正是最近一次成功切换且当前 deploy 仍是该次版本”时启用；若之后有人用旧 `macro/deploy` 改了版本，则不套用旧快照，仅按当前配置/请求重新激活目标版本。若你显式传 `controlMode`，以请求为准。
- **旧 macro 模型的 symbols 来源**：sidecar 没有 symbols 字段时：若当前 deploy 就是该版本用 deploy.symbols → 否则 report.data.symbols（baseline）→ 否则旧 4 币默认。训练时 `--symbols` 自定义但 sidecar 无 symbols 的旧模型可能显示 4 币（需要未来训练器写 sidecar.symbols）。
- **持仓检查范围**：只检查 D-01 `state/paper.json` 的 `positions`；交易所手动开的仓位、未成交挂单不在检查内（平仓走 `closePaper`，会尝试平掉 D-01 记录的 `positions`；实盘 reduceOnly 未在等待窗口内成交/被拒 → `flatten_failed/incomplete` 并回滚）。`flatten` 使用现有 `submitProposal`/`recoverExecution` 路径，不新造下单/平仓代码。
- **自动回滚的会话**：重启的是“旧 goals 的新会话”（`runId` 会变，`restored:true`）；不会恢复旧 `runId`。已平仓位不可恢复；失败前旧 loop/session 会被停掉再恢复，期间有短暂窗口无 loop/无会话。
- **`previous` 与旧 `macro/deploy` 的关系**：`previous` 取最近一次成功激活的 `lastActivation.previousVersion`；用旧 `POST yuanxi/macro/deploy` 手动改版本不会更新它。此时 `rollback` 仍会尝试 `last.previousVersion` 作为目标，但因为 `last.version !== 当前 deploy.version` 不会套用旧配置快照（只按当前配置重新激活目标版本）；稳妥做法是直接 `activate` 选定版本或重新做一次激活再 rollback。
- **goals 边界**：`profitPct/lossPct` 限 0.1..100，`hours` 限 1..720，`maxTrades` 取整 1..10000；非法/缺省回落当前 `startGoals`（paper hours 至少 `days*24`；live 用 `startGoals.hours`）。
- **失败回滚 + 手动 rollback 的 config**：只恢复 activation 触碰的字段（universe、yuanxi 的 enabled/engine/mode/timeframe/horizonBars/autoFallback/fallbackEngine/stalePolicy/controlMode/control、trading.mode/liveEnabled）；`capital/startGoals` 不写、原样保留；`previous.config` 快照不含密钥。
- **外部训练**：service-dev / 研究训练不在 D-01 作业系统里；`GET` 只显示 macro 的 run/progress + 手动 `register` 的 external job；不会自动发现外部进程（需 `register`）。v3 正式训练产物落盘后会被 fullmarket research 扫描自动列出（状态 `ready`，但接入仍受 v3 live 限制）。
- **UI 没有 import/register 表单**：导入/登记用 API（见 §4）；UI 只做目录、训练中、按钮+确认、回滚。旧 macro 手动部署/回退按钮仍保留在旧模型卡（不经过本次安全编排，走原 `deployMacro` 语义）。
- **`OUSDT` / 172 覆盖**：`macro.js` base 正则已是 `{1,24}`（market-engine-dev），真实 172 标的全部 covered（含 `OUSDT`）；`tests/yuanxi-model-coverage.test.mjs` 断言 deploy 172 symbols 全部解析为 covered target。`current.universeCount=172` 与 `deploy.symbolsCount=172` 按模型 symbols 写。若你显式选 `blend`/`classic_*_aux`，`uncoveredPolicy` 不强制 flat（经典可参与真正未覆盖的标的）。
- **旧 `yuanxi/macro/deploy` 端点未改造**：它仍只写 deploy/阈值并可能启停旧 loop，不做会话/trading.mode/universe 切换；一键“用于实盘/用于模拟盘”请用新 `models/activate`。旧端点保留兼容。
- **`controlMode` 仅写配置**：仲裁逻辑由 task-46（`quant/yuanxi/arbitration.js`）实现；`activate` 同时写 `yuanxi.controlMode` 与 `yuanxi.control.mode`（若存在 control 对象）；`saveConfig` 会按 task-46 归一化。task-46 未落地前该字段仅存储；默认 `model_primary`。旧 `yuanxi.mode` 被设为 `primary`。
- **服务/网络**：激活/回滚会调用真实 OKX（仅当 target=live 且 gate 通过时才有可能下单/平仓）；开发测试没有真实执行。真实切换前请确认当前实盘持仓（本次默认实盘仅 AMZN 0.03）与风险；lead 操作。
- **默认 state 未被本次开发改动**：catalog 只读扫描；测试全在临时目录；未运行任何真实 activate。实际 `registry.json`/`last-activation` 在首次 import/activate 前不存在。

## 9. 关键文件/行号（实现位置；工作树含 task-46 并发改动，行号可能漂移）

- `packages/d01-quant/quant/models/util.mjs`：路径/原子写/sha256/pid/waitFor。
- `packages/d01-quant/quant/models/contracts.mjs`：8 种 controlMode、`liveTradingReadiness`、`controlModeOf/effectiveControlMode`。
- `packages/d01-quant/quant/models/fullmarket.mjs`：runtime/env 覆盖、refresh 参数、`fullmarketCapabilities`、`v3Capabilities`、`buildFullmarketDeploy`。
- `packages/d01-quant/quant/models/loops.mjs`：deploy 读写/恢复、`readLoopState`、`deployFullmarketModel`、`startFullmarketLoop`/`startModelLoop`/`stopModelLoop`。
- `packages/d01-quant/quant/models/catalog.mjs`：scan macro/fullmarket/registry、training jobs、`buildModelCatalog`、`canActivate` 原因。
- `packages/d01-quant/quant/models/registry.mjs`：`importModel`/`registerArtifact`/`appendModelAudit`/`readModelAudit`/`saveLastActivation`。
- `packages/d01-quant/quant/models/activation.mjs`：`activateModel`/`rollbackModel`/`performRollback`。
- `packages/d01-quant/index.js`：顶部模型 imports（`buildModelCatalog`/`importModel` 等）+ `readOnlyViews` 加 `yuanxi/models` + 路由（`modelCatalogNow`/`modelActivationDeps`/`endpoint('yuanxi/models'...)` 等，位于 `yuanxi/macro/finetune` 之后、`return () => { for (const dispose of disposers) ... }` 之前）。未改动 task-46 的 control 块与旧 macro 路由。
- `packages/cockpit/client.js`：ZH/EN `cockpit.yuanxi.access.*`；`modelsCatalog` 等状态；`modelOpenConfirm`/`modelSubmitConfirm`/`modelOpenRollback`；目录轮询 effect；`modelAccessCard` + `accessConfirm` 弹窗；body 挂载。根 `client.js` 由 `scripts/bundle-client.mjs` 重建（含 task-46 设置区 + 本区）。
- `tests/model-fixtures.mjs`、`tests/yuanxi-model-registry.test.mjs`、`tests/yuanxi-model-activation.test.mjs`、`tests/yuanxi-model-loop.test.mjs`、`tests/yuanxi-model-integration.test.mjs`、`tests/yuanxi-model-coverage.test.mjs`、`tests/yuanxi-model-config-compat.test.mjs`、`tests/yuanxi-model-api.test.mjs`、`tests/yuanxi-ui.test.mjs`（新增末尾 7 个用例 + harness routes/helper）。

## 10. 环境变量（可选覆盖；默认值见上）

| 变量 | 作用 |
|---|---|
| `D01_STATE_DIR` | D-01 state root；activate 的 `stateRoot` 始终显式取运行时值；测试用临时目录 |
| `D01_FULLMARKET_STATE_DIR` | 隔离 fullmarket state（默认 `C:\deepseek-harness\fullmarket-state`），扫描 `research/*report*.json` |
| `D01_FULLMARKET_DATA_DIR` / `D01_FULLMARKET_LIVE_DATA_DIR` | fullmarket live 数据目录（默认 `C:\deepseek-harness\fullmarket-live-data`；live.py `--data-dir`） |
| `D01_FULLMARKET_SEED_DIR` | 种子数据目录（默认 `C:\deepseek-harness\fullmarket-data`；refresh `--seed-dir`） |
| `D01_FULLMARKET_LIVE_PY` / `D01_FULLMARKET_REFRESH_PY` / `D01_FULLMARKET_V3_LIVE_PY` | 脚本路径覆盖 |
| `D01_FULLMARKET_REFRESH_CMD` | 完整 refresh 命令覆盖（否则按 python + refresh.py `--once --out-dir … --seed-dir … --json` 生成） |
| `D01_FULLMARKET_PYTHON`、`YUANSHI_MACRO_PYTHON`、`YUANSHI_PYTHON` | Python 解释器（默认找 `C:\deepseek-harness\.venv\Scripts\python.exe`） |
| `D01_FULLMARKET_INTERVAL_SEC` / `D01_FULLMARKET_GRACE_SEC` / `D01_FULLMARKET_DEVICE` | fullmarket loop 的 `--interval` / `--grace` / `--device`（默认 30 / 180 / auto） |
| `YUANSHI_MACRO_LIVE` | 旧 macro live.py 覆盖（沿用 macro-train）；`startModelLoop('macro')` 透传 |
| `D01_MODEL_ACTIVATION_FLATTEN_WAIT_MS` | 实盘 reduceOnly 平仓成交等待上限（默认 10000ms，0..60000） |

> 注：`GET yuanxi/models` 的 `current.effectiveControlMode` 在未配置 `control.mode`/`controlMode` 时显示 `legacy`（即旧 `mode=primary` + `autoFallback` 仲裁）；确认弹窗/activate 的默认 `controlMode` 仍是 `model_primary`（会显式写入）。
| `D01_FULLMARKET_UNIVERSE` / `D01_FULLMARKET_DIR` | 旧 fullmarket catalog 读取（沿用既有 `quant/yuanxi/market.js`，本层不改） |
