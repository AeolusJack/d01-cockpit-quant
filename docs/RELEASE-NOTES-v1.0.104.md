> **已被 1.0.105 取代（经典策略权重透明化：生效 1.6 vs 待验证候选/稳健性拒绝）**

# D-01 Cockpit v1.0.104 — 进化/经验全自动（无需人工确认，可事后否决）+ LLM token 窗口/预算 + 经验与备份清理

2026-12-20 · Windows x64 · **1.0.104 取代 1.0.103**。本版落实三件事：① 经验/复盘/Meta 经验不再等人工确认：机械正反检验通过即**自动晋级**、反向自动证伪、无优势自动过期；人只看结果、随时可标争议/证伪/归档否决；② LLM 自动任务改为**窗口 + 批量 + 预算**：新闻剧本每小时只对“新标题”批量调一次，Meta 经验最多 6h 一次，brain 仍 60min 一次，统一记 token 账本并设 30 万/日上限；③ **只保留系统进化用得到的经验**：失败/过期/陈旧/不可回测的经验与其图谱/实验残留自动清理；旧保留备份 5 份→1 份（753MB→199MB）。

## 1. 进化/经验全自动（人工只在事后否决）

- **经验生命周期**（`memory/experiences.js`）：
  - `validateExperience` 的机械正反镜像检验现在直接决定结果：`方向一致`且 sample≥8 → **自动 validated**（`approvedBy='auto-evolve'`）；`反向更强` → **自动 falsified**；`无差异` → **自动 expired**；样本不足 → 保留候选待更多数据（不会进入核心）。
  - 新增 `autoEvolveExperiences()`：每 **15 分钟**自动批量验证候选、自动晋级/证伪/过期，并清理失败/陈旧/不可回测经验及其 experiments/graph 节点/边；保留 **validated** 与仍新鲜的候选（≤12h）；`meta` 提案如带 `regime:`/`yuanshi:` 这类不可回测 key 会被拒绝（提示词只允许 BTCUSDT/ETHUSDT/SOLUSDT 等可回测标的）。
  - 新增 `autoMetaPropose()`：LLM 提案改为**6 小时窗口**，且只有产生新 review/decision/execution 数据时才调用；自动提出的候选同样走自动验证。
  - **自动复盘提炼**：`self-evolution` 调度器发现最近复盘（`lastGood().review`）就自动 `distillReview` 成候选，不再需要点“从最近复盘提炼”。
  - **人工否决保留**：`validated` 经验仍可被人工 `标为争议 / 证伪 / 归档`（立即从 `memory_core` 生效范围移除）；`disputed` 可重新验证；人工不再需要点“人工确认晋级”（UI 按钮已移除）。
  - 新增 `POST /d01/api/memory/auto-evolve`（立即跑同一自动流程；测试/诊断用；也可 `failedKeepHours:0` 直接清理失败项）与自动调度（启动 20s 后首跑，此后每 15min）。
- **其它进化路径**：经典策略自动验证/稳健性审计/自动晋级（1.0.100 已自动）、ONE 自动训练/自动部署/自动回滚（1.0.100）、自进化权重（一直自动）、新闻事件自动入库、政策/人物剧本已自动确认（`autoConfirmDrafts({force:true})`，文案改为“已自动确认；可删除/否决”）。
- **仍保留人工确认的安全边界**：把交易模式切到**实盘/强制平仓/切换 live** 这类不可逆资金操作仍需人工确认；原始数据审计修正仍可人工处理。这两类不是学习/进化审批；学习产物（经验、模型、权重、剧本、策略）自动推进，人可事后否决/回滚。

## 2. 本次 1.0.104 实测（08:00–08:10Z）

- 自动 Meta（6h 窗口）第一次运行：`08:00:28 auto-meta` 创建 3 条候选（BTC/SOL/ETH，修复后均为可回测 key）；`08:00:41 auto-evolve`：验证 4 条 → 晋级 0 / 证伪 3 / 样本不足 1 / 清理 1，保留 13；随后自动/手动批次累计把旧 AAOI（sample 4 不足）、重复旧候选、不可回测 key 全部清理。
- 最终由自动流程把**所有旧经验 + 自动生成的失败经验**清掉：`memory_experiences=0`、`memory_graph_nodes(kind=experience)=0`；`memory_core=243` 格、`experience_ids` 引用 0（没有可用的已验证规则）。结论：**没有一条通过正反镜像，所以没有保留任何无用经验**；下一次通过机械检验的规则会自动晋级并进入核心，不需要人工点确认。
- 自动验证记录：`08:04:10` 验证 4 条 → 证伪 1 / 清理 3；`08:07:07` 验证 3 条 → 证伪 3；手动清理批次 `pruned 9`、再 `pruned 4` → 保留 0。`experienceAutoOutcome` 单测覆盖 通过→validated / 反向→falsified / 无差异→expired / 样本不足→重试。**目前尚无 validated 规则，这是检验结果，不是保留 candidate 充数。**
- 备份与经验残留：旧 `retention-backup` 5 份（753MB）已清理为 **1 份**（`retention-20261220T060738Z`，199MB）；`retention.js` 的 `backupKeep` 默认 5→**1**（以后只保留最新回滚点）。DB 备份在 `C:\deepseek-harness\demo\memory-before-104.db`。`memory_events` 原始证据（snapshots/decisions/execution）仍保留：它们是经验验证/审计/`memory_core` 的输入，不属于“绝对用不到”；`memory.db` 约 200MB + WAL。

## 3. LLM token 窗口 / 批量 / 预算

- **统一 token 账本**（`llm.js`）：每次真实 API 调用把 `usage` 写入 `<state>/llm-usage.json`（按日、按 task、最近 200 次）；`GET /d01/api/llm/usage` 可查今日 calls/prompt/completion/cached/total、剩余预算、callsLastHour、窗口配置。新增配置默认：`llm.dailyTokenBudget=300000`、`llm.actorScanMinutes=60`、`llm.metaEveryHours=6`（`llm.intervalMin` 仍 60 控制 brain）；超日预算时 `requestJson` 在**发起网络请求前**抛 `LLM_DAILY_BUDGET`，自动任务暂停到次日 UTC（不会无限烧 token；可在设置调高）。
- **新闻/剧本（actors）**：从每 30min 无脑请求改为 **60min 窗口 + 只发送从未发送过的新标题**（`world-llm-cache.json` 记录已分析 headline，7 天过期/最多 2000 条）；每批最多 20 条、单次一次请求、`maxTokens 4500`；如果窗口内没有新标题 → **0 次 LLM 调用**（`llmSkipped:'no-new-headlines'`）；规则识别仍每次运行，自动确认/建档不等人工。
- **Meta 经验**：`metaPropose` `maxTokens 16000→6000`，由 `autoMetaPropose` 控制最多 6h 一次且仅当有新数据；`autoFixAudit` `16000→6000`；brain 仍每小时 1 次（`task:'brain'`，maxTokens 16000）；coach/audit/meta 均打 `task` 标签进入账本。
- **实测 token**：08:00–08:10Z 多次调试运行合计 **7 次调用 / 31,426 tokens**（prompt 22,913 + completion 8,513，cached 2,432）；其中 actors 1 次 4,448 tokens（20 条新标题批量）、meta 3 次共 ~18.6k（因调试重置了 6h 窗口）、brain 1 次 3,613；预算 300,000，剩余 268,574。缓存已记录 20 条 headline，下一次窗口若头条未变将直接跳过（0 请求）。后续正常节奏约：brain 24 次/日 + actors ≤24 次/日（仅新标题）+ meta ≤4 次/日（6h 窗口）；预计远低于 30 万/日上限。

## 4. 测试 / 资产 / 状态

- 全量 JS：**760 tests / 759 pass / 1 skipped（Windows 无 symlink 权限）/ 0 fail**（`C:\deepseek-harness\demo\full-tests15.out.txt`）；新增 `tests/auto-evolution-104.test.mjs` 4 项（自动结果判定、经验保留/清理、LLM 账本+预算前置拒绝、接线）；同步更新 `memory.test`/`session-flow.test` 的人工闸门旧断言；Python 未改（1.0.102 的 12 项仍通过）。
- 资产：exe **116,292,711** / SHA-256 `C3033E9849DCC7B0DCBC3EE9801272955BC40EB360DACBFF3778351C12ED321E`；blockmap 121,948 / `BD67328EC1D38B095414C7AF2A0FF9E9670360922AD20152956202F026BE6E2D`；latest `C99FB0B93E109B7B3E2FA536A66D88C1CA62CBEADFACBC7A718A4EF19DA71AE0`；sha512 `FYhOU79WcpfMHw+CCcKhx0ghAgZI+emAvii7g5pV7HNCuh4g31wJ3ALiDpfFhrGOv6+aV+Ed2a30qzywX5CxBg==`；releaseDate `2026-12-20T08:09:18.277Z`；桌面/下载 1.0.104。
- 当前：app PID 50668（CDP 9385，唯一窗口）；ONE worker 50848；live loop 45968；ONE active r34 / rounds 51；health ok、session running、tickError null；macro：12h / 12h|1 / profiles 4 个 / loopRunning true / validSignals 70 / error 消失；`/evolution/self` 200；`/llm/usage` 7 calls / 31,426 tokens / 300k；`memory_experiences=0`、经验图谱节点 0；retention-backup 1 份。
- 未做/边界：实盘切换/强制平仓仍需人工（资金安全）；原始数据审计可人工修正；LLM 预算用尽仅暂停 LLM 自动任务（规则/模型/交易不受影响）；经验自动验证目前均未通过，故没有 validated 规则。
