> **已被 1.0.111 取代（模拟盘会话卡/入口真正移出运行台，只留在自动训练页签）**

# 1.0.110 — 自动训练页严格 paper-only（自定义资金真正生效）+ 经验校验修复 + 认知盲区动态化

> 回应：① 自动训练与实盘又混在一起；设自定义资金后仍要再启动模拟盘、且用了实盘资金；② “规律与验证”点正反校验报 SQLite `Provided value cannot be bound to SQLite parameter 1`；③ 认知盲区永远 0/5 样本、没有任何变化。

## 1. 根因（来自 1.0.109 后真实状态）

14:04Z 用户操作后的状态：`liveSession` 曾被启动/停止；`shadowSession` baseline 变成 **4.6544U**（实盘资金），`autotrain.startEquity=4.6544`，`capital_reset` 理由写“实盘资金 4.65U”；同时训练成交 journal 变 0。链路：

1. 训练页的 **“开始训练”** 走旧 `POST /autotrain/start`：它用 `loadState().equity`（**live 主账本**）作资金，并调用 `startSession(...)` **不传 account → 启动 live 主会话**；完全忽略页面已选的自定义资金。
2. 训练资金接口 `/autotrain/session/start` 的 `capitalMode` 默认是 **`live`**；页面“启动训练盘”/旧 `AutotrainBadge` 自动迁移用 `{}` 调用时，就把 shadow 重置成 live 权益 4.65U（自定义值被覆盖）。
3. `/autotrain/stop` 用 `getSession()`/`stopSession()` **无 account → 停的是 live 主会话**。
4. 训练页 `sessionRunning = state.session.status === 'running'` 读的是 **live 会话**；用户把 live 停掉后，即使 paper shadow 明明在跑，页面仍显示“训练模拟盘未运行 / 启动训练盘”——所以“还让我再去启动模拟盘”。
5. `startAutotrain()` 从 `DEFAULTS` 重建 state，**每次开始训练把 journal/history 清空**（旧训练成交/经典学习证据丢失）。
6. 经验校验报错：`/memory/experience` 返回 `{ok, experience}`，前端 `loadExperience` 把**整个 wrapper** 存进 `ev.experience`；抽屉按钮读 `ev.experience.id` 为 undefined → 发 `{days:180}` 无 id → `getExperience(db, undefined)` → SQLite bind 参数 1 错误；`ev.error` 显示为“读取失败：…”。
7. 认知盲区：`computeMetrics` 从所有 `market.snapshot` 生成 459 个场景（大量 0 决策），`unknown` 按 cases 升序取前 40 → 永远先显示同一批 **0/5**；且返回项没有 `key`/`minSamples`（UI 显示 undefined）；覆盖率分母用全部 tick 场景（大量 0 决策），看起来不动。

## 2. 修复

### A. 自动训练页 = 严格 paper-only，live 任何接口都不碰
- 新统一入口 `startTrainingTrack(body)`（`/autotrain/start`、`/autotrain/session/start` 共用）：
  - **dual** → 只操作 `account='paper'` 的 paper-shadow；**paper-only** → 只操作 paper 主账本；**live-only** → 拒绝并提示先开启 paper shadow；**绝不触碰 live primary 会话/账本/真实账户**。
  - 资金模式：`keep`（默认，保持当前训练资金，不重置）、`custom`（`capitalUsd` 必填 >0，只重置训练盘）、`live`（**显式**选择才把真实钱包余额复制为训练盘基准，仅训练盘，不动实盘会话/下单）。
  - 自定义资金真正生效：`resetPaperState(capital, account)` + `startSession(goals, account)` + `resetAutotrainCapital(capital,{source,liveEquity})`；只有资金变化/显式重启且运行中才重置；`keep` 运行中不重置。
  - 返回 `trainingSession` / `trainingSessionRunning` / `trainingAccount` / `trainingEquity` / `trainingSource`；`/autotrain/status` 同样暴露训练会话状态，**与 live 会话分开**。
- `/autotrain/stop`：只停止训练会话（dual→paper shadow、paper-only→paper 主账本）并只平训练仓；**不再调用默认 live stop**；live 保持原状。
- 客户端 TrainingView：
  - `sessionRunning = train?.trainingSessionRunning === true`（不再读 live `state.session`）。
  - 新增 `runTrainingStart(form,{restart})`：**“开始训练”/“启动训练盘”/“应用资金并重启训练盘”都走同一流程**；页面选择的 `custom` + 输入值随请求发送，不再被 `/autotrain/start` 忽略；`AutotrainCard.onStart` 接入。
  - 资金选项默认 **保持当前训练资金**；另列 `自定义 U（只用于训练盘）`、`以实盘资金 X U 重置训练盘`（X 用真实 live 钱包，不再用 paper 镜像）。
  - 文案明确“训练盘/paper shadow；live 主轨不变”；不再因为 live 停止而显示训练模拟盘未运行。
- `startAutotrain()`：保留已有 `journal/history`，新开一轮只把 `journalOffset` 移到末尾；不再清空经典学习证据。
- AutotrainBadge 自动迁移 `{}` 调用现在是 `keep` → 只启动训练盘，不会重置成实盘资金、不会启动 live。

### B. 经验详情/正反校验 SQLite 报错
- 前端 `loadExperience` 解包 `data.experience ?? data`，校验 `experience.id` 存在；按钮 id 正常。
- 后端 `validateExperience`、`transitionExperience`、`experienceDetail` 以及两个 POST endpoint 全部加 **id 必须为非空字符串** 的守卫，缺 id 返回清晰错误而不是抛 SQLite bind 异常。
- 经验行详情现在能正常显示标题/假设/实验；点“正/反镜像检验”能正常发起校验。

### C. 认知盲区：只展示活跃低样本，计数真实变化
- `computeMetrics`：
  - `definedContexts` = 所有观察到的 instrument×regime；新增 `activeContexts` = 至少有 1 条决策的场景；`coveredContexts` = active 中 cases≥minSamples。
  - **覆盖率 = covered / activeContexts**（不再让大量 0 决策 tick 场景把覆盖率压成几乎不变的低值）。
  - `unknown` = **active 且 1..minSamples-1 条决策** 的场景，按 cases 从高到低排序（进度最高的在前）；每项含 `key`、`instrument`、`cases`、`minSamples`。
  - 0 决策场景只计入 `unseenContexts`，不列入 0/5 列表；新增 `unknownTotal`/`note`。
- UI：显示“已定义 / 有决策 / 达到最小样本 / 未触及”；盲区行使用 `item.key ?? item.instrument` 与 `item.minSamples ?? 5`；无活跃盲区时说明“当前没有 1–4 样本的活跃盲区；未触及 N 个尚无决策，未计入覆盖率”；超过 12 条显示总数。随着新决策，cases/覆盖率/排序都会真实变化。

## 2.1 附带修复：失败记忆挂错端点

1.0.108 把 `failureLessons` 附在 `/memory/concept` 而不是 `/memory/evolution`，导致“规律与验证”页失败记忆显示 0；1.0.110 已同时附在 `memory/evolution`（实测失败教训 32 条、暂停标的 5 个/方向 1 个）。

## 3. 验证与状态

- 新测试 `tests/separation-learning-ui-110.test.mjs` 4 项：autotrain 启停保留 journal/history；缺经验 id 不抛 SQLite；认知只列活跃低样本且 key/minSamples 正确；训练页 UI/API 只走训练 account。
- 全量 JS：**782 tests / 781 pass / 1 skipped / 0 fail**。
- 发布后实测：
  - 通过 `/autotrain/session/start {capitalMode:'custom', capitalUsd:500}` 将训练盘恢复为 **500U**（仅 paper shadow）；`/session` 的 live 仍 `stopped(manual)`、live 钱包未动；`trainingSessionRunning=true`；`autotrain.startEquity=500`。
  - `/autotrain/stop` → 仅 shadow 停止，live 仍 stopped；`/autotrain/start {capitalMode:'keep'}` → shadow 以 500U 重新运行，live 未启动；live 账户保持 flat。
  - 经验详情通过 API 获取到真实 id；对候选经验执行 `/memory/experience/validate` 返回正常结果，不再出现 SQLite 绑定错误。
  - `/memory/metrics` 认知：`definedContexts/activeContexts/coveredContexts/unseenContexts` 与 `unknown` 中 `key/minSamples` 正确，0 决策场景不再显示为 0/5。
- 视觉检查：训练页显示训练模拟盘运行中、当前训练资金 500U、自定义资金被选中并生效；经验抽屉可打开、正反校验无“读取失败”；认知盲区不再固定 0/5。构建/发布资产见最终报告。
