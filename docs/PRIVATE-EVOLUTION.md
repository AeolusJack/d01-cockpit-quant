# 私用增强：演化记忆（v2.9.0）

本文件只属于本机私用副本，记录本轮在 D-01 量化插件内新增的“演化记忆”能力、边界与验证方式。不要把这个分支/目录推到公开仓库。

## 这轮加在哪

全部在 DSH 插件内部，单入口、五视图、演化作为量化面板内部的一个页签，没有新增客户端或独立服务。

| 层 | 位置 | 作用 |
| --- | --- | --- |
| 存储 | `packages/d01-quant/quant/memory/store.js` | `state/memory.db`（SQLite WAL）：事件、快照、证据、经验、实验、版本谱系、聚合图 |
| 采集 | `quant/memory/capture.js` | 引擎 tick 末尾、运行开始/停止、策略保存时留证据；幂等、不阻塞 |
| 读模型 | `quant/memory/query.js` | 轨迹、时间长河、图查询、邻居、路径、证据缺口、研究导出 |
| 度量 | `quant/memory/metrics.js` | 证据完整率、复盘覆盖率、验证覆盖率、认知覆盖、系统指标、分组 |
| 经验 | `quant/memory/experiences.js` | 候选→验证→人工晋级；反事实；复盘提炼；Meta Brain；外部决策模拟 |
| 谱系 | `quant/memory/lineage.js` | 运行配置/策略/提示词版本与差异 |
| HTTP | `packages/d01-quant/index.js` | `/d01/api/memory/*` 只读查询与受控研究写入 |
| MCP | `packages/d01-quant/mcp/tools.js` | 11 个只读/研究工具，不能下单、改密钥或自批经验 |
| 前端 | `packages/d01-quant/client.js` | 「演化」页签：图谱、时间长河、轨迹、规律与验证、研究快照 |
| 行情联动 | `packages/market-radar/client.js` | K 线真实决策/执行标注，点击跳到演化轨迹 |

设计原则：证据优先、缺失标“未知/部分”、统计相关不等于因果、外部 Agent 只能研究、晋级必须人工确认。

## 数据契约（摘要）

- 事件：`event_id / type / run_id / occurred_at / parent_ids / payload / availability / legacy`，按 `event_id` 去重。
- 缺口：`complete / partial / unavailable / na`；磁盘 80% 提醒、90% 减采样，只删旧 tick，不删被引用证据。
- 经验：`candidate → validating → validated / disputed / falsified / expired / archived`；`validated` 必须带 `approvedBy`。
- 图：节点按类型聚合，边携带关系类型与证据引用；投影可按 `asOf` 冻结。

## 使用

1. 正常启动/停止一轮量化（纸面或实盘由你原有设置决定）。
2. 打开「D-01 量化」→「演化」：先看聚合图，点节点看邻居；「时间长河」点某天冻结历史；「决策轨迹」看那一轮当时真实事件。
3. 「规律与验证」里：从最近复盘提炼候选、提交自己的可证伪假设、跑正/反镜像检验；只有你点“人工确认晋级”才会变成已验证。
4. K 线图上的 ▲ 标注来自真实记忆事件，点击会跳到对应运行的轨迹。
5. 研究完成后可“导出证据”：只含事件/经验/图谱清单，不含 API key、账户或私钥。

## 边界（刻意保留）

- 演化页签只读：不会启动/停止引擎、不会改配置、不会碰交易所。
- 反事实/镜像检验只写实验记录，不改变原运行；历史重放不重新推演。
- 外部 Agent / MCP：只能读取、提交候选经验、跑机械检验；不能自批、不能改风险参数、不能下单。
- 导入记忆包只接受 `d01.memory.package.v1`，事件作为 `legacy` 研究证据，不恢复运行。
- 认知覆盖在样本不足时显示“未知”，不会用 0% 冒充结论。

## 验证

```bash
# 源码与生成物一致
npm run check

# 全量回归（含 9 个记忆用例）
npm test
```

本轮结果：`npm run check` 通过；`npm test` 200/200 通过。

## 备份与恢复

- 安装前已备份用户数据与 profile 清单：
  - `~/Documents/d01-suite-backup-20261130/state/`（原 `~/.dsh/d01-quant/state`）
  - `~/Documents/d01-suite-backup-20261130/profile-package.json`
  - `~/Documents/d01-suite-backup-20261130/pnpm-lock.yaml`
- 要完全回到旧版：把备份的 `state/` 放回 `~/.dsh/d01-quant/state`，在 DSH 插件页把 `d01-suite` 重新指回 GitHub 版本并重载。
- 记忆库删除：停用插件后删除 `state/memory.db*` 即可；不会动原有 `session.json / paper.json / execution.json / archive/`。
- 私有源码：`/Users/apple/Documents/d01-suite-private`。远端已改成只读上游 + 本地私有 bare 仓库，公开仓库无法直接 push。

## 已知限制

- 策略版本谱系以“保存时的文件内容哈希”为准，没有自动为每次参数微调生成草稿分支。
- Meta Brain 需要在原有设置里启用模型并填好 API key；未配置时按钮会返回离线原因，不会伪造结果。
- 旧历史（2.9.0 之前）没有事件级证据，只能标记 `legacy/partial`，不会被补造成“完整”。
- 图谱布局是确定性的轻量 SVG，没有引入图形库；节点很多时依赖聚合与筛选。

## 本机验证记录（2026-11-30）

验证环境：本机 DeepSeek Harness（Web GUI 127.0.0.1:61749），profile 内以本地目录方式安装 2.9.0，状态目录沿用 `~/.dsh/d01-quant/state`（升级前已全量备份）。

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 插件加载 | PASS | `/d01/api/about` 返回 2.9.0；插件重载后原纸面会话自动 resume，runId/持仓/计数保留 |
| 引擎采集 | PASS | 真实 tick 持续写入 `memory.db`：events 204+、evidence、scenarios、nodes/edges 均增长，`capture.ok=true` |
| 决策轨迹 | PASS | `memory/trace?runId=...` 返回 ticks/decisions/orders/brain/risk/reviews 计数、场景、首末 tick 与事件链 |
| 图谱/度量/证据缺口 | PASS | graph、metrics（证据完整率 100%、复盘覆盖 0%、认知覆盖 44.4% 且未知单列）、gaps、river 均按契约返回 |
| K 线标注 | PASS（接口） | `memory/markers?key=BTCUSDT` 返回真实 `execution.order`，含价格/原因/traceable |
| 经验生命周期 | PASS | candidate 直接 validated 被拒；validated 缺 approvedBy 被拒；“正反镜像”校验写入独立 experiment（sample 27，normal -0.36 vs reverse -0.09） |
| 研究导出 | PASS | `memory/export` manifest `d01.memory.package.v1`，事件/经验/图/场景齐全 |
| 自动测试 | PASS | `node --test tests/memory.test.mjs` 9/9；`npm test` 200/200 |
| 页面视觉/点击 | NOT_RUN | 本机浏览器需 Host 配对登录，自动化未获授权；需登录后刷新页面做人工验收（约 5 分钟） |

### 人工验收步骤

1. 打开 DSH，刷新页面；进入「量化」面板，应看到新增「演化」Chip，切换不打断正在运行的纸面会话。
2. 星图点一个节点 → 右侧抽屉出现邻居与证据；拖动冻结到历史时刻再“回到实时”。
3. 切「决策轨迹」，选最近 run → 能看到行情输入、信号、风控、委托、大脑、复盘；点 decision 事件可生成反事实实验。
4. 「规律与验证」新建候选 → 点“正反镜像检验” → 进度到 validating；再点“人工确认晋级”才变 validated。
5. 「行情」页 K 线底部应出现“▲ N 个可回溯信号”，点击跳回量化演化轨迹。
6. 若不满意，回滚方式见下文。

### 回滚

- 停用插件：`plugin_manager` remove `d01-suite`，或恢复备份目录 `~/Documents/d01-suite-backup-20261130/`（state 全量 + profile 依赖清单）。
- 用户数据不回滚：`memory.db` 是新增文件，删除即可重置记忆库；`config.json/session.json/execution.json` 未被迁移或改写。

## 第二轮反馈落地（v2.9.1）

### 界面

- 顶部品牌栏的 Star/交流群/赞助改为右对齐，左侧预留 88px 给 macOS 窗口按钮；量化/行情面板内重复的“D-01 量化 / D-01 行情”标题已删除。
- 「演化」从 5 个页签扩展为 8 个：总览、概念图、决策轨迹、时间长河、规律与验证、数据审计、成长度、第三视角。每个页签顶部有 `?`，悬浮或展开即可看到“这是什么 / 怎么看”。
- 概念图改为泳道布局：行情 → 决策 → 执行 → 复盘 → 经验 → 系统，节点显示样本数，边显示关系与次数；点击节点打开样本抽屉，样本带 runId 可直接跳到决策轨迹。旧环形散点图不再使用。
- 第三视角用一张系统图串起行情、引擎、采集、memory.db、审计、核心、决策、纸面、复盘、经验验证、版本、界面/MCP，并标出两处人工闸门（审计修正、经验晋级）和只读边界。

### 数据审计与核心资产

- `memory_audit`：12 条规则检查缺字段、负价格、非法方向/动作、越界置信度、缺证据、孤儿图边等。每条可人工修正，修改会写回事件 payload 并留下 actor/note。
- 一键 AI 批量处理：先做确定性归一化（buy→long、hold→none、置信度夹取等），只有配置了模型才会请求批量建议，且逐条校验，不会盲写。
- `memory_core`：按“标的 × 市场状态”聚合审计状态、样本、胜率、期望与经验约束，形成可复用核心资产；审计未处理或样本不足会标 `blocked/caution/thin`。
- 引擎侧核心修正：`blocked` 禁止新开仓，`caution` 风险预算减半，只影响开仓与预算，不平仓、不改退出、不触达实盘；每次修正写 `core.guard`。
- 历史数据口径：图投影是派生数据，孤儿边自动清理；采集上线前的“缺证据”属于历史事实，列为提示而不参与仓位惩罚。

### 成长度与数据流

- 九级：1 记录者（有事件）→ 2 观察者（500 事件/50 决策/80% 完整）→ 3 复盘者（1 复盘/100 决策/30% 覆盖）→ 4 归纳者（3 候选/200 决策/2 复盘）→ 5 检验者（1 实验/1 经验到验证中）→ 6 沉淀者（3 已验证/50% 复盘覆盖）→ 7 覆盖者（60% 认知/10 上下文/500 决策）→ 8 稳定者（5 已验证/95% 完整/基准不退化）→ 9 进化者（30 天/1000 决策/8 已验证/80% 认知/70% 复盘/无关键待办）。
- 数据流：tick/决策/委托/风控/复盘 → memory.db 事件 → 审计修正 → 结构化核心 → 引擎开仓/预算；经验候选 → 正反镜像实验 → 人工晋级 → 回写核心约束；版本谱系记录每次策略/配置变化。

### 验证

- `npm run check` 通过；`npm test` 207/207。
- 真机：2.9.1 已重载；快照含 `core`、18 个单元全 `ok`；审计 243 条提示（无关键）、图谱泳道接口正常；用户会话保持运行未中断。
- 页面视觉仍需登录后人工确认（Host 配对限制），步骤同上。

## 第三轮反馈落地（v2.9.2）

### 决策轨迹

- 之前“— decision decision / {}”不是数据缺失，而是接口返回 `eventId/occurredAt/payload`，前端却读 `row.eventId/row.occurredAt/row.payload` 且摘要函数依赖 payload，三者都没有，所以时间、摘要、抽屉全空。
- 现在 chain 直接携带 `time/summary/title/payload`；前端按类型着色、按“动作·标的·价格·置信·原因”显示人话摘要，抽屉先展示结构化字段，原始 payload 折叠，决策仍可生成反事实镜像。

### 数据审计

- 同一规则合并成组：显示条数、严重度、涉及标的、最近时间，以及四段解释（是什么/为什么/影响/怎么处理）。
- 组内可“按此规则 AI 批处理”（只处理该规则）、逐条修正、或“标记为历史已知”（置 ignored，保留原始记录，不再计入待办）。`decision_evidence_missing` 明确标成采集上线前的历史事实，避免误伤仓位。

### 时间长河

- 河道按时间从左到右流动，每天一个浮球：大小=事件量，颜色=当天已实现盈亏，球内数字=平仓笔数。
- 点浮球展开当天：决策数、开仓、平仓、胜/负、盈亏、胜率、权益、运行轮数、涉及标的、当日委托与决策样本；可“看这一天轨迹”继续下钻，或“冻结到这一天”只看历史投影。
- 单日数据也铺满整条河道；日期按本地时区聚合，不再出现 UTC 偏移导致的“昨天”。

### 验证

- `npm test` 210/210；`npm run check` 通过；bundle 452985 bytes。
- 真机：2.9.2 重载成功；`memory/trace` 返回可读摘要，`memory/river` 返回当天 263 决策/101 平仓/盈亏 -812.84 与 114 条委托明细，`memory/audit` 分组为 1 组 260 条提示；用户会话保持运行。


## 第四轮：决策证据与数据完整性（v2.9.4）

- 每条新决策都带 `evidence`（如 `bars:BTCUSDT:<barTs>`）、`snapshotId`、`tickEventId`，以及 `inputs`（价格、24h、市场状态、features、K 线、来源、延迟）、`outputs`、`reasoning`、`dataQuality`。
- 旧决策只补有据可查的字段：按同一 run、同一标的、occurred_at 之前最近一份 `market.snapshot` 回填，写 `backfilled: true`；找不到快照就保持未知，不猜。
- 开仓本身写一条 `decision`（action `open-long`/`open-short`，status `filled`）；被核心修正层阻断时写 `blocked` 决策；委托携带 `decisionEventId`。
- 图投影增加 `decision -> snapshot` 的 `based_on` 边，证据链可以从决策直接走到当时快照。
- 演化轨迹抽屉展示证据、当时输入、执行计划、数据质量与推理贡献；研究快照抽屉先展示指标行，原始 JSON 折叠。

## 数据契约 v2（v2.9.5）

演化页读取的每个字段都必须先在量化运行的采集端落盘，避免“页面要、源头没有”。
`quant/memory/contract.js` 是这份契约的唯一清单：

- `CONTRACT_VERSION` 与 `CONTRACT`：按事件族列出必填路径与中文名，新字段只增不改。
- `contractAudit(db,{limit,since})`：按字段统计覆盖率；默认从 `contract.since`（首次升级后的采集时刻）开始，
  旧事件不回写，也不拖低新数据的分母。
- `GET /d01/api/memory/contract`：给演化总览与审计页提供同一份缺口数据。
- 采集端预留 `payload.extensions`，后续模块可在不改事件表结构的前提下追加自描述字段。

上游补齐的关键字段：

| 事件 | 新增 |
| --- | --- |
| market.snapshot | session、stats（权益/成本/持仓明细/回撤/Sharpe）、market 市场宽度、regimeCounts、strategies、configHash、extensions |
| decision | portfolio、risk、configHash |
| execution.order | notional、margin、leverage、slippageBps、fees、exitReason |
| risk.action | portfolio、configHash |
| brain.report | latencyMs、usage、promptVersion（配置指纹） |
| scenario | fees、funding、expectancy、maxDrawdownPct、sharpe 等 |
| session.start | 脱敏配置快照 |

新增字段时：先加 `CONTRACT` 行，再在 `capture.js` 写入，最后补 `tests/memory-contract.test.mjs`。
