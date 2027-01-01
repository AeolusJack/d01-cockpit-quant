# D-01 UI 审查与修复记录（task-51，2026-12-18）

范围：`packages/d01-quant/client.js`（运行控制 / 统计 / 新决策链）、`packages/cockpit/client.js`（元始页决策链）、根 `client.js`、`tests/quant-ui-render.test.mjs`、`tests/yuanxi-ui.test.mjs`。  
不改后端 trace/engine/index/session/execution（由 task-50 market-engine-dev 提供字段）；不改已运行安装版、不 build/install/restart、不改默认 state、不 commit。  
截图由 lead 在 build 后拍（建议文件名见下）；本文件不冒充真实运行截图。

## 1. 问题清单（修复前 → 根因 → 修复后）

| # | 位置 | 修复前 | 根因 | 修复后 / 状态 | 截图 |
|---|---|---|---|---|---|
| 1 | 量化 · 运行控制 goalLine（中英） | 显示 `目标 止盈 {{profit}}% · 止损 {{loss}}% · 周期 {{hours}}h` | DSH `t()` 使用单花括号 `{name}`；字典误写 `{{name}}`，`t(key, params)` 不匹配 | `run.goalLine` 改为 `{profit}/{loss}/{hours}`（中英）；全仓只扫 D-01 源码，d01-quant / cockpit 无其他 `{{}}` 误用；market-radar 自己的 `{{}}` 模板器不动 | 32-run-control-fixed |
| 2 | 量化 · 运行控制指标 | `已平仓 ? 0 / 99999`、帮助符与数值/斜杠混排、列不对齐、窄屏换行错位 | 4 个 `Stat` 在 flex-wrap 里各自宽度、HelpTip 紧跟 label 同一行，数值无右对齐栅格 | 卡片重排：顶部权益/本轮盈亏/实时点+更新时刻；指标用响应式 grid（`auto-fit minmax(148px,1fr)`）+ 每格「标签行（`?` 仅跟标签旁，title/aria-label）/ 数值行（右对齐、tabular-nums、单行省略，title 展示完整值）」；止盈/止损进度独立响应式两列；`已平仓（含手动）` 单独 label | 32-run-control-fixed |
| 3 | 量化 · 已平仓口径 | `已平仓 0 / 99999` 与已开仓 2/持仓并存歧义 | 未说明 manual close 是否计入；后端旧 `session.trades` 漏记手动平仓（task-50 已修） | label 改 `已平仓（含手动）`；hint 写明「本轮已平仓笔数（含手动平仓；不含仍在持仓的开仓），用于最多笔数上限」；值使用 `progress.trades`（session 兜底）；task-50 保证 `/close` 后 trades +1、positionsCount 减 1；`maxTrades=99999` 显示 `0 / 99,999`（千分位） | 32-run-control-fixed |
| 4 | 量化 · 时长/权益不实时 | 运行中一直显示旧 session 的 ~1.46h / 100000；只有 reload 才更新 | ① `armQuantPoll` 只在 apply 时按当时 session 状态选 5s/300s，start 后没有重排 → 仍等 300s；② 5s 轮询用 `loadAll({tick:true})` 驱动引擎 tick；③ elapsed 用快照里的静态 `progress.elapsedHours`；④ 无快照到达时间/服务器时钟校准；⑤ 切页/恢复不刷新 | ① `loadAll` 结束按当前 session 重排轮询（`rearmQuantPoll`）；`d01-session`/`d01-suite:prefs` 事件也重排；② 运行中 5s 轮询改 `loadAll({tick:false})`（读 lastGood + 当前 session/账本，不驱动 tick）；③ 本地 1s 秒表用 `session.startedAt`（或 `progress.startedAt`）计算 elapsed，`serverNow/asOf` 在快照到达时校准（`serverNow - snapshotAt`），`progress.elapsedHours` 只作兜底；④ 顶部显示 `● 实时 · 更新于 HH:mm:ss`；⑤ Panel 切 view、visibilitychange、focus 立即 `loadAll(tick:false)`；start 先即时快照再补一次 tick，stop/mode 后立即 loadAll；⑥ `refreshRevision` 保留旧响应丢弃 | 32-run-control-fixed |
| 5 | 量化 · 高频策略轨迹页 | `TrajectoryPage` 拉 `/world/strategy/traces` 全量后 `sorted.map` 全渲染 + 全量 SVG 点 | 无渲染上限；数据只增不减 | 默认只渲染最近 50 条（`TRACE_LIMIT=50`）+ 汇总 `显示 50 / 共 N 条策略轨迹（默认最近 50 条…）` + `显示全部 N 条` / `仅显示最近 50 条` 切换；图表只取 visible 段；完整历史交给保留/导出策略（task-49） | 可选截图 |
| 6 | 元始页 · 决策链/思维链不可见 | 只有预测、训练、模型版本；看不到模型「为什么/怎么下这一单」 | 无 trace 后端 API/UI | 新增「模型决策链 · 实时思维链」卡（元始页 runBanner 之后、统一模型/训练室之前；`data-trace-panel`）：见下节 | 33-trace-chain、34-trace-ring-json |
| 7 | 其他页签 · 帮助符/undefined/raw key 审计 | 见下节「审计结果」 | — | 部分改写；未改项记录原因 | — |

## 2. 决策链 / 思维链面板（元始页）

- 位置：元始页 `runBanner` 之后、`unifiedCard`/`宏观看板` 之前（首屏显眼）；`data-trace-panel`。
- 数据源：`GET /d01/api/yuanxi/decision-trace?limit=50&current=1[&symbol=<key>]`（task-50 schema `d01.yuanxi.decision-trace.v1`；5s 独立轮询，不改 15s status / 3s-10s macro / 5s-12s models 轮询）。
- 副标题逐字：`可核查的输入 / 输出 / 归因链，不是 LLM 内心独白`；另固定显示 `无 attention 权重…不是 LLM 内心独白，也不伪造内心独白。`（`data-trace-no-attention`）。后端 `attention.available=false, weights=null`，UI **不显示任何伪造的注意力/内心独白**；模型只展示真实输出（probUp/Down/Flat、confidence、threshold、highConf、direction、modelNet/size 等）。
- 头部：`control.label/mode`、`model.family + activeVersion`、`更新于 HH:mm:ss`、标的下拉（来自 `symbols`，支持全市场 172 个轻量摘要）、`刷新决策链`。
- 当前判定（`data-trace-current`）：
  - 标题行（`data-trace-chain-head`）：标的、`action` 中文/英文 chip（open/hold/watch/skip/blocked/close/rejected/cooldown/waiting/other）、`reasonCode` 映射文案 + 原始人话 reason、模型版本/周期/时间。
  - 五段链（`data-trace-stage` 顺序）：`输入`（现价/最新 K 线/质量、regime/worldScore/worldScale/worldBlock/flow/session、worldEvents、memory 样本/胜率/期望、evidence 特征组、featureContract 名称/维度/hash、classic 经典信号或 fastPath 明确标注）→ `模型` → `仲裁`（mode/legacy/driver/经典 vs 模型/agree/conflict/加成/缩放/风险乘数/summary）→ `风控/计划`（riskBudget/cappedBy/ATR/leverage/组合摘要/entry/stop/target1/target2/planExplain）→ `执行/输出`（position/order status/fill/fee/slippage/cooldown/lastTrade/最近 events/session 计数 + outputs）。
  - 每段只显示关键标量（空值不显示）；长值单行截断 + `title` 完整值；不铺全量特征向量/密钥。
  - 真实默认态（legacy / 模型未覆盖 / ring 未写入）兼容：`model.present=false` 显示 `否（未覆盖 / 未参与）` 且不伪造涨/跌/横盘概率；`arbitration.mode=legacy` + `engine=classic` + `driver=flat` 与 `summary` 人话可读；`execution.order` 标为「最近订单（可能为历史单）」（`execution.note` 一并展示）；无 ring 时 `该标的暂无 ring 记录（仅显示当前判定）`；真实默认 state probe 已做成渲染 fixture（无 undefined/NaN）。
  - `展开只读 JSON`：折叠默认；`<pre data-trace-json>` 深拷贝截断（字符串≤220、数组≤12、深度≤7）、密钥类字段脱敏 `[redacted]`、循环保护；只读。
- 最近 ring（`data-trace-ring`）：只显示当前标的的最近判定；默认 **20 条**，>20 显示 `显示全部 N 条`（最多 50）；每条为按钮（`data-trace-recent` / `data-trace-action`），点击切换查看当时的链（`历史 ring 条目` chip），再点取消；附 `显示 shown / total 条（ring 上限 300）；最近 50 条滚动保留`（来自 `limits`/`retention`）。不会渲染无限历史。
- 空态：`ok:true, empty:true` 或 current/recent 全空 → 显示后端 `message` 或 `暂无判定记录；等待下一个 tick 或模型判定写入最近 ring。`（`data-trace-empty`）。
- 失败态：`ok:false` 或网络错误 → `data-trace-error` 显示原因 + `保留上次结果，5 秒后自动重试`；**保留上一份成功 trace**；首次失败仍可展示错误 payload 里的 ring/元信息（`ok:false` 用 `message/error` 兜底，不直接当空态）。
- 响应顺序：effect 内 `alive + seq`；切标的/切回视图/手动刷新时旧请求丢弃（测试覆盖 held 旧 AMZN 响应不能覆盖 BTC）。
- 颜色：开仓绿、平仓/冷却 WARN、阻止/拒单 UP、其余灰；`reasonCode` 映射（低置信·不交易、等待 live 预测、版本切换中·等待下一 live 边界、未上线/部署未激活、拒单冷却、风控冻结、世界模型阻断、组合风控阻断、未达阈值、订单待成交/被拒、手动平仓、止损/止盈平仓…），未映射时回退后端人话 `reason`；中英 key `cockpit.yuanxi.trace.*`。
- 依赖/限制：字段以 task-50 最终 schema 为准；`attention` 如实无；`reason` 通常是中文，英文界面仅在 reasonCode 已映射时完全英文化（未知 code 回退中文原因）；ring 保留/裁剪由后端 writer（≤300 条/24h）与 task-49 retention 负责；UI 不写 ring、不清空历史。

## 3. 其他页签「同类问题」审计结果

已扫（只读/源码+渲染）：
- **d01-quant `{{}}`**：仅 `run.goalLine` 两处，已改；没有其他 `{{...}}` 字典。market-radar 的 `{{version}}` 等由它自己的 `replace(/\{\{(\w+)\}\}/g)` 渲染，**未动**（已验证仍有 `{{version}}`）。
- **HelpTip / `?`**：d01-quant 的 `Stat` 为「标签行（含 HelpTip）+ 数值行」两行结构，AccountCard（本轮盈亏/累计已实现/累计盈亏/峰值/回撤/胜率/盈亏比/资金占用…）仍用 `Stat`；帮助符在标签旁，不在数值里；本次未改 AccountCard 结构（避免不必要布局回归）。RunCard 改为自定义 metric 单元格（`data-run-metric-value`）彻底分离。其余 HelpTip 都在 Section 标题/表单 label 旁（settings/风控/模式说明），不与数字混排。
- **undefined / NaN**：新增稀疏 snapshot 渲染测试（无 `stats`/`progress`，只有 running session + venue）→ 页面无 `undefined`/`NaN`，elapsed 用 `session.startedAt` 兜底；`fmtMoney/fmtPct/fmtPrice` 均有 null/NaN 守卫；`fmtCount` 新增。
- **高频列表**：`TrajectoryPage`（策略轨迹）本次加 50 条默认上限 + 汇总 + 展开（见 #5）。`ArchiveView` 走 `archive?limit=60`；执行流水 `execution?limit=30`；经验云 `memory/experiences?limit=100` / lineage 120 / snapshots 40 / audit 80；演化按 run/节点查询（`memory/trace`、`node` 查询 limit 80）；模型接入目录由 task-47 独立轮询（5s/12s）+ 列表。**未改**：`ExperienceCloud` 的 threads、`LibraryView` 规则库、模型接入卡列表——数据量小或已有后端 limit/展开逻辑，且写范围/回归风险考虑；保留现状，交由 task-49 retention 与各 owner。
- **raw i18n key / raw placeholder**：新增 `cockpit.yuanxi.trace.*` 中英齐全；yuanxi 既有 literal-key 测试覆盖；quant 字典 `ctx.locale.bind` 正常（测试用带单花括号插值的 t 验证 goalLine 真实文本）；未发现其他 `{{}}` 误用。
- **retention 摘要（task-49 已落盘）**：collector 已在同一 `packages/d01-quant/client.js` 的 `CloudCard`（数据与云）加入「存储与保留」卡片（`GET /d01/api/storage/retention`、`POST /d01/api/storage/retention/run`、`GET .../backups`；热/归档/冷/备份/模型/缓存大小、最近整理、下次到期、自动开关、策略、错误、`立即整理（备份后压缩）`/`刷新存储摘要`）。本次工作**保留并打包**该卡片（最终 `client.js` 已含 `存储与保留` / `立即整理（备份后压缩）`），未覆盖、未重复造；决策链只消费 task-50 的 `retention/limits` 做 ring 说明，策略轨迹摘要提示完整历史见保留/导出策略，与「数据与云」摘要互补。默认 state 的 apply 由 collector 完成（备份 `retention-20261218T112428Z`）；本 UI 未触发 apply。
- **模型接入/元始**：task-47 activation UI（模型与接入/一键实时/模拟盘/确认弹窗）与 task-46 控制模式未改动；本次只在元始页插入决策链卡（runBanner 之后），不改其顺序与行为；`yuanxi-ui` 旧 40 条全部保持通过。

## 4. 验证

- `tests/quant-ui-render.test.mjs`（新增真实渲染 harness）：运行控制 3 条 + 稀疏快照 1 条 + 策略轨迹/占位符静态 1 条。
  - 覆盖：goalLine 单花括号真实插值；`?` 不在数值行（`data-run-metric-value` 无 `?`，label 行有 role=note）；grid/右对齐/等宽；`0 / 99,999`；权益/本轮盈亏/更新时刻；1s elapsed（1h30m00s→01s→05s）；5s 轮询无 `tick=1`；手动平仓 trades 1/opens 2/positions 1；旧 held poll 不覆盖新 refresh；mode/stop/start 后立即刷新 + 空闲不 5s 轮询；稀疏 snapshot 无 undefined/NaN。
- `tests/yuanxi-ui.test.mjs`：新增 3 条决策链渲染测试（全量链/ring/JSON/切标的；5s 轮询/旧响应/失败/空态；真实默认态 legacy/模型未覆盖/无 ring probe）；`43/43` 通过（旧 40 条全部通过，含 task-25/28/35 的元始/训练室/模型版本/部署测试）。
- 最终一轮：`quant-ui-render (5) + quant-toolbar (2) + yuanxi-ui (43)` 合跑 **50/50 pass**；全量 `tests/*.test.mjs` **612 tests / 611 pass / 1 fail**——唯一失败是旧 Windows 环境问题 `inspectBundle rejects a bundle containing a symlink`。task-50 的 `tests/yuanxi-decision-trace.test.mjs` 8/8 pass（后端 trace 在 19:23 落地后复核）。
- `node --check`：d01-quant client / cockpit client / 根 client；`scripts/bundle-client.mjs --check` up to date。

## 5. 未做 / 已知限制

- 未在真实桌面/已运行 app（1.0.63）上截图或操作：本任务不 build/install/restart、不改默认 state；截图由 lead 在 1.0.58+ build 后拍。建议：`32-run-control-fixed.png`（运行控制卡全貌：网格/数值/无 `?` 混排/实时更新时刻）、`33-trace-chain.png`（元始页决策链五段链 + 副标题 + 无 attention 标注）、`34-trace-ring-json.png`（最近 20 条 ring + 展开只读 JSON）。
- `decision-trace` 后端已于 19:23 落地 `quant/yuanxi/trace.js` + `index.js` 路由（schema 与本节一致）；若 build 时服务尚未重启到含该路由的版本，卡片会显示加载/空态/「决策链暂不可用」+ 保留旧数据，不崩；schema 字段缺失时各段降级为 `无数据`/`—`，不伪造。
- 没有 attention 权重可展示：后端明确 `available=false`；UI 不含 CoT/内心独白式文案。
- trace `reason` 为中文人话；英文界面仅对已映射的 `reasonCode` 英文化，未知 code 仍显示后端中文 reason。
- 手动平仓后的计数由 task-50 后端保证；UI 仅按 `progress.trades/opens/positionsCount`（session 兜底）显示；若后端未返回新字段，则旧口径下仍可能显示旧计数（回退不崩）。
- 其他页签未做全站分页改造：仅策略轨迹加了 50 条上限；其余依赖已有 limit/后端容量与 task-49 retention（见 §3）。
- 本轮未改 `packages/cockpit/client.js` 的模型接入/控制模式/元始训练室布局，只插入决策链卡；未改 market-radar 的 `{{}}` 模板引擎；未改根 package version。
