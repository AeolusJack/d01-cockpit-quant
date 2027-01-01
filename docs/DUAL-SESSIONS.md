# 双轨：模拟盘 + 实盘同时开启 / 复用（task-54）

状态：**已实现 live 主轨 + parallel paper shadow**（后端 + API + 测试；UI 由 task-58/ui-dev 接；activation 由 task-53 协调）。未 build/install/重启/commit/默认 state；未真实切 live、未真实下单（开发隔离 state + mock 信号/账本；路由源/helper 测试）。

## 1. 结论 / 支持范围

**支持**：一个 active 模型、**同一个推理 loop、同一批 forecasts/signals** 同时驱动两套账户：
- **live 主轨**：真实 venue 执行（既有 `submitProposal`/`order-settlement`/`reconcile`/`reject-cooldown`/live mirror 路径，**完全不变**）；
- **paper shadow**：纸面账户，用独立账本/会话/审计日志/资金风险/持仓/计数/复盘；**不写 live orders/cooldowns/ledger，不调任何实盘下单/平仓函数**。

**不支持（明确差距）**：
- 不支持「paper 主轨 + live 并行」（即 paper 主模式同时真实下单）；本轮选择 live 主最安全，因为实盘下单仍只走既有 live 路径。首次从 paper-only 开双轨会把当前 paper run 迁移为 shadow，primary 切 live。
- 不支持同一时刻两套 live；只有 live + 一个 paper shadow。
- **paper shadow 首版未做**：risk monitor 的 `derisk`/`lock` 部分减仓（只做会话目标止盈/止损/时长/最大笔数、stop/target、独立组合 caps、独立 per-trade risk budget、独立 equity）；paper shadow 不进 `messages`/手机通知；`trace` 面板仍只读主轨（live）那一套（`execution-paper.json` 可审计，但没有 per-account trace/explain）；paper shadow 的 `captureSession` 记忆采集未接。
- 不支持同一 tick 内两轨各跑一次完整引擎评估（评估只做一次 → 同一 signals；paper shadow 用自己的持仓/预算执行；**不会启动第二个 loop**）。
- `/start?target=both` 的 live 真实持仓检查只校验真实 venue 持仓为空 + 无 pending；**不做自动 flatten**（拒绝并提示先平实盘/用 activation）。真实 live 仍需用户显式 confirm + `liveEnabled` + keys + `simulated=false`。
- 真实默认 state 未开启 both；默认仍是 paper-only（`parallelPaper` 未配置）。

## 2. 配置 / 账本 / 会话文件

```jsonc
// config.json
"trading": {
  "mode": "live",            // both 必须是 live 主轨（paper-only 时 parallelPaper 休眠）
  "liveEnabled": true,       // 真实逐笔启用；both 必需
  "parallelPaper": true,     // 新增；仅 mode=live 时生效
  "okx": { "simulated": false }
}
```
- **both 判定**：`trading.mode==='live' && trading.parallelPaper===true`（`dualEnabled`）。默认 false；不会自动开 live；paper-only 时 `parallelPaper` 无效果（仅 paper）。
- live 未 ready（无 key / `liveEnabled=false` / `simulated=true`）时：`venueInfo().live=false`。若 `parallelPaper=true` 且 mode=live，engine **跳过主轨模拟**（不会把 live 账本当 paper 跑），paper shadow 仍照常运行；`dual.liveReady=false`、`sessions.live.active` 仍 true 但 `running` 取决于 live session 状态/无真实成交；文档明确“live 未 armed 时主轨暂停，paper 继续”。

| 账户 | 会话文件 | 账本 | 审计日志 | 说明 |
|---|---|---|---|---|
| 主轨（paper-only 时=paper；live/live-only/both 时=live） | `state/session.json` | `state/paper.json`（`paper.json` 在 live 是 live mirror，历史如此） | `state/execution.json` / `orders.json` / `reject-cooldowns.json` | 旧行为完全不变 |
| paper shadow（仅 both 生效） | `state/session-paper.json` | `state/paper-parallel.json` | `state/execution-paper.json` | 独立；不写 orders/cooldowns；不触 venue |

- `session.js` 的 `getSession/start/stop/markEquity/resume/noteTrade/noteTrades/noteOpen/noteOpens/syncOpens/syncTrades/saveReview` 增加**可选 account 参数**：`'paper'` → shadow 文件；默认/空 → legacy 主轨。默认调用/旧测试不变。
- `paper.js` 的 `loadState/saveState/resetState` 增加可选 account 参数：`'paper'` → `paper-parallel.json`；默认 `paper.json`。
- **旧 paper-only 不迁移**（继续 `session.json`/`paper.json`）；仅首次 `target=both` 时把当前 paper 会话/账本复制到 shadow，并重置 live 主轨为新的空账本/会话（真实账户必须空仓）。
- **从当前默认 paper/fullmarket 状态开 both**：`POST /start?target=both&confirm=1`（见 §3）：
  - 复制当前 paper `session.json`→`session-paper.json`、`paper.json`→`paper-parallel.json`（保留 runId/历史/持仓/equity/opens/trades）；
  - `paper-parallel` 继续跑（若之前 running）；若 paper 会话 stopped/idle，则按同样 goals 启动新的 paper shadow；
  - live 主轨：重置 `paper.json` 为 `capitalPlan().equity`（venue 权益；当前真实 5.98 空仓场景为 5.98；若权益 <1 按 capitalPlan fallback），`session.json` 新建 live 会话；**loop 不重启**；同一 loop 的 forecasts 同时服务两轨；
  - 写 config `trading.mode='live', liveEnabled=true, parallelPaper=true`。
  - **不静默平仓**：真实 venue 仍有持仓 → 拒绝 `live_positions_require_flatten`；有 pending order → 拒绝；不自动 flatten。若已有真实持仓，先用现有实盘手动平仓或 `models/activate` 的 flatten（confirm）流程，再开 both。
  - 已是 live-only → both：不改 live 会话/账本；新建 paper shadow（`paper-parallel.json` 用 `capitalPlan().equity`、`session-paper.json` 新建），写 `parallelPaper=true`。
  - 已是 both：幂等（补齐缺的会话/账本，不重启 loop）。
  - 失败回滚：尽力恢复原 paper 主轨文件、config；shadow 文件可能保留但 `parallelPaper` 未开则休眠；下一次 paper→both 会以当前 paper 主轨覆盖。

## 3. API 契约（已发 ui-dev；最终以代码为准）

### 读
`GET /d01/api/snapshot`（旧字段保留）：
- 旧顶层 `session`/`progress`/`stats`/`risk` = **主轨**（both 时 live；paper-only 时 paper）；
- 新增 `sessions:{paper:Track, live:Track}`、`dual:{enabled,mode,primary,parallelPaper,liveReady,liveArmed,paperShadow,sharedLoop,paperLedger,liveLedger,files,note}`。
- `Track`：`{key:'paper'|'live', active, running, primary, source:'primary'|'shadow'|'inactive', ledger:'primary'|'paper-parallel'|null, session(sessionView|空), progress(progressOf|null), stats(paper.summarise|null), equity, pnl, opens, trades, closedTrades, positionsCount, inheritedPositions, runPositionsCount, startedAt, endsAt, goals, maxTrades, loop:{shared:true,running,liveState,note}, note}`。
- `endsAt = startedAt + goals.hours*3600e3`（running 且有 hours）；`loop.shared=true` 两轨同值，不启动第二 loop。
- `GET /d01/api/session`：同返回 `sessions`/`dual`，并保留旧 `session`/`progress`/`stats`（主轨）+ `venue`/`config`/`capital`。
- `/snapshot` 缓存/磁盘 lastGood 路径与 `/session` 都用当前 session + 当前两账本重算（fresh progress/sessions），不会返回旧 progress（task-50 行为延续）。

### 启停（显式 target；默认=旧主轨）
- `POST /d01/api/start?target=both&confirm=1&profit=&loss=&hours=&trades=`
  - 需 `confirm=1`；校验 `liveTradingReadiness`（keys + non-simulated；`confirm=1` 是本接口显式开启 `liveEnabled` 的唯一方式）；真实持仓/pending 拒绝；迁移/启动/写 config（见 §2）；不重启 loop。
  - 成功：`{ok:true,target:'both',primary:'live',session,sessions,dual,progress,stats,goals,migratedPaperHistory,note}`；已 both 幂等。
  - 失败 code：`confirm_required` / `live_not_ready` / `live_positions_unknown` / `live_positions_require_flatten` / `live_pending_orders` / `dual_enable_failed`。
- `POST /d01/api/start?target=paper`：
  - both 时：**只启动 paper shadow**（`session-paper.json`；主轨 live 不动）；返回 `{ok,target:'paper',primary:'live',session(paper),sessions,dual,progress}`；已 running → `{ok:false,error:'already running',...}`。
  - paper-only：旧语义（启动主轨 paper）。
- `POST /d01/api/start?target=live`：仅当 current mode 已是 live（live-only/both）→ 旧语义启动主轨（both 不改 shadow）；**paper-only 时拒绝** `live_mode_required`（不会自动切 live；首次 both 用 target=both；首次 live-only 用 `models/activate target=live`）。
- 无 target：旧语义（paper-only 启动 paper 主轨；live 模式启动 live 主轨）；响应新增 `sessions/dual`。
- `POST /d01/api/stop?target=live|paper|both`（默认/primary/live = 主轨）：
  - `target=paper` 且 both：仅 `stopPaperShadow(reason)`（只停 `session-paper.json`；exitPolicy.onStop='close' 只平 `paper-parallel.json`；live 完全不动）；
  - `target=live`/默认：只停主轨（both 时 live；paper shadow 继续）；`target=both`：主轨 + paper shadow 各自停（各自 flatten 只动自己账本）；
  - target=paper 在 live-only：no-op `paper shadow 未启用`；paper-only target=paper → 主轨（旧）。
  - 返回保留旧 `{...result,closed,review}` + `target,primary,paperStopped,paperClosed,sessions,dual,progress`。
- `POST /d01/api/close?key=...&target=live|paper|both`：
  - 默认/live：现有 `closePaper`（实盘/live 主轨；paper-only 时=paper 主轨）；
  - `target=paper` 且 both：**只** `closePaperShadow`（读 `paper-parallel.json`；marks 来自 lastGood；写 `execution-paper.json`；paper session trades+1；不调实盘、不写 orders/cooldowns）；返回 `{ok,target:'paper',trades:paperTrades,paperTrades,stats(paper),session(paper),progress(paper),sessions,dual}`；
  - `target=both`：先 paper shadow、再 live 主轨，各自结果 `{trades(主轨/live),paperTrades}`；`target=live` 在 paper-only 拒绝 `live_track_inactive`；`target=paper` 在 live-only 拒绝 `paper_track_inactive`。
- 模型激活/切换/回滚（activation-dev task-53 已确认）：
  - `models/activate` 仍只接受 `target:'paper'|'live'`；**首次 paper→both 用 `/start?target=both`**（activation 不加 target both）。
  - both 已开启后：`target:'live'`/rollback 只操作主轨（`session.json`/`paper.json`/loop/deploy）；shadow 文件不被停/平/删；`buildActivationPatch` 不清 `trading.parallelPaper`；`extract/restoreConfigSnapshot` 保留原值（rollback 回 paper-only 时清 false；回 both 保留 true）→ 新 loop/新模型 forecasts 继续同时服务两轨。
  - both 下 `target:'paper'`：activation-dev 保护为拒绝 `parallel_active`，除非显式 `leaveParallel:true`（不静默降级/停 live）；停 paper 单轨请用 `/stop?target=paper`（只停 shadow，不通过 activation）。
  - hide/load 模型不动会话/loop；rollback 只换 loop/deploy + 主轨。

## 4. 执行语义（engine.buildSnapshot / runPaperShadowTick）

每个 tick：
1. 评估一次 `instruments`（同一 active 模型、同一 loop/forecasts、经典/模型仲裁/plan 同一份）。
2. 主轨（live）：既有代码路径不变（proposals → submitProposal → order-settlement/reconcile/cooldown；`session.json`/`paper.json`）；`dualCfg && !venue.live` 时跳过主轨执行（不把 live mirror 当 paper 模拟）。
3. paper shadow（`runPaperShadowTick`，仅 tick 且 `dualEnabled`；由独立 `session-paper.json` running/runId 驱动）：
   - 用同一 `instruments` + **paper 自己的持仓**重建 updates（`modelUpdatePolicy` 按 paper 持仓、stalePolicy/frozen、transform、exitPlanFor）；
   - 自己的 sizing：`portfolioRisk(paper.markedBook)`、world/training/session/sniper、`modelRiskBias`、control `riskMultiplier`、entryThreshold（与主轨同规则）；独立 per-trade risk budget / 组合 caps / 持仓上限（paper.step 内 `PAPER_DEFAULTS.maxPositions` 等）；
   - 共享全局门：frozen（只禁新开，仍管退出）、worldBlock、`gateFor`（memory core gate）、dataQuality（`usableMark` → degraded 不交易）、模型/forecast 不可用、config 变化/kill-switch；
   - **不受 live 专属阻塞**：live recovery/pending/reconcile、live 拒单/冷却、live 组合敞口/持仓、live 成交/仓位；paper 自己的 portfolio/仓位/预算也不影响 live；
   - `paper.step(paper-parallel, updates, {..., proposals:null})` → 纸面成交/止损止盈/trail/翻转；无任何实盘调用；
   - 计数：opened → `noteOpen('paper')`；events → `noteTrades(events.length,'paper')`；再 `syncTrades(closedThisRun,'paper')` 只升不降；`execution-paper.json` 记 open/close（`venue:'paper-parallel', account:'paper'`）；`markEquity('paper')`；若会话目标（profit/loss/time/trades）触发 → 按 `exitPolicy.onStop` 只平 paper 账本（`closePaperShadow`）、`saveReview(review,'paper')`、写 paper log。stop 后的 flatten 不计入 trades（与主轨口径一致）。
   - 失败捕获，只写 paper log，不影响主轨 tick。
4. 主轨的 risk/holding policy/brain/capture/review 等对 live 主轨生效；paper shadow 不复用 live 的 `risk`/`summary`/`session`；主轨 snapshot 顶层仍 live。
5. **独立会话**：停 paper 不影响 live；停 live 不影响 paper shadow（paper session running 时继续跑，即使 live stopped）；两轨都停=idle；paper 无单；live 无 key → paper 仍跑（mode=live+parallelPaper；主轨跳过）。同一 loop 的 forecasts 由 provider 读取；不启动第二个 loop、不重复推理/刷新。

## 5. 安全边界

- paper shadow **永不**调用 `submitProposal`/`closeSelected`/`closeEverything`/`closePaper`（源测试断言）；只操作 `paper-parallel.json`/`session-paper.json`/`execution-paper.json`；不写 `orders.json`/`reject-cooldowns.json`/`execution.json`；不触 venue/reconcile/pending。
- live 仍只走既有 venue gate：`mode=live` + `liveEnabled` + keys + `simulated=false`；`/start?target=both` 要 `confirm=1` 才写 `liveEnabled`，且真实持仓/pending 拒绝，不静默 flatten。
- 当前默认 state 未开启 both；不自动开 live；实时账户 5.98 空仓不被本任务触碰（无真实网络调用/无真实下单）。
- 真实 live 仍需用户确认；开发/测试全部隔离 `D01_STATE_DIR` + mock instruments；**未做真实 venue 端到端**（paper shadow helper + 旧 live 链路测试 + source 断言；实盘单路径本轮未跑真实网络）。
- `maxTrades`：paper shadow 用它自己的 `session-paper.json.trades`（含运行中 manual/shadow自动平仓；stop 后 flatten 不计）触发自己的停止，不影响 live；live 同理。
- 两轨共享全局 kill-switch：worldBlock/frozen/dataDegraded/模型不可用会同时禁止新开；但 live 单账户拒单/冷却/敞口不阻断 paper（反之亦然）。

## 6. 测试

`tests/yuanxi-dual-sessions.test.mjs`（6 tests，隔离 temp state，无网络）：
- dual 判定（paper-only/live-only 单轨，live+parallelPaper 才 both）；`buildDualView` 两轨/主轨/inactive skeleton。
- 迁移：当前 paper session/ledger→shadow；legacy 不丢；idempotent；`overwrite:true`（paper-only→both 再启用以当前 paper 为准）。
- 同一 signals：paper shadow 开仓独立账本（1000U 预算 vs live 100000U）；live ledger/session/orders/cooldowns 不变；live BTC 拒单+冷却不阻断 paper 开仓；第二 tick hold 不重复；degraded 数据全局门两轨都不开。
- paper 平仓（`closePaperShadow` manual）只动 paper：trades+1、live 不动、无 orders；`stopPaperShadow` 只停 paper + 按 exitPolicy 只平 paper；live 仍 running；停 live 后 paper 继续开仓。
- `runControlView`：`sessions.live/paper` 独立 equity/session/progress/opens/trades/positions；旧顶层 session/progress=live 主轨；index 暴露 `sessions/dual`。
- API 源断言：`/start?target=both` confirm/liveReady/真实持仓拒绝/迁移/config；target=live 不静默切；`/stop?target=paper`→stopPaperShadow；`/close?target=paper`→closePaperShadow；tick 调 runPaperShadowTick、dual 未 armed 跳过主轨；paper shadow 不调用实盘函数/不写 orders/cooldowns。

全量：`node --test tests/*.test.mjs`（见完成消息；旧 Windows symlink 1 fail 为既有）；`bundle-client --check` 由 ui-dev client 决定（本任务不改 client）。`node --check` 所有改动文件。

## 7. 启用 / 回滚 / 注意

**启用 both（推荐流程，当前默认 paper/fullmarket 场景）**：
1. 确认真实账户**空仓/无 pending**；确认 liveEnabled 将由 confirm 打开、OKX 非模拟盘、keys 就绪。
2. `POST /d01/api/start?target=both&confirm=1`（UI 用对应按钮/确认弹窗；不要用 `/models/activate target=both`，activation 只接受 paper|live）。成功后：`dual.enabled=true, primary='live'`；`sessions.live`（主轨/真实执行）+ `sessions.paper`（shadow，当前 paper 历史迁移保留）；loop 不变。
3. 后续切模型/回滚：用现有 `models/activate target=live` / `rollback`（both 保持；paper shadow 不被停/平/删）；当前 both 下 activation `target=paper` 被拒（除非显式 leaveParallel），要只停 paper 用 `/stop?target=paper`。
4. 关闭 paper 单轨：`/stop?target=paper`（可再 `/start?target=paper` 重启 shadow）；关闭 live 单轨：`/stop?target=live`（paper 继续）；两轨都停：`/stop?target=both`。
5. 彻底回 paper-only：停 both 后把 config `trading.mode='paper', liveEnabled=false, parallelPaper=false`（或用 activation 回 paper/rollback 按 activation-dev 的 leaveParallel 流程）；paper shadow 文件保留，可把当前 shadow（`paper-parallel.json`/`session-paper.json`）作为 paper 主轨恢复（本任务未做自动 reverse-migrate；需手工/后续工具；不假装一键）。

**何时不要开 both**：真实账户有持仓/未确认 flatten；keys/liveEnabled/simulated 条件不满足；只想模拟/研究；无法承受真实下单风险时。默认不开 live；首次 both 必须 confirm；**live 主轨是真实下单**，paper shadow 只是并行模拟。

**已知差距**：paper shadow 的 risk monitor derisk/lock、通知、captureSession、per-account trace/explain、`/execution` 分轨视图、paper→live 反向一键迁移未做；`/start?target=both` 仅源/helper 测试、未真实 HTTP/真实 venue E2E；真实账户非空时不做自动 flatten（明确拒绝）。这些均在此文档与完成消息中声明，不冒充已支持。
