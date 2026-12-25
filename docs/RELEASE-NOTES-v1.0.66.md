# D-01 Cockpit v1.0.66（已被 1.0.67 取代）

> 1.0.67 修正了 1.0.66 的「已平仓」计入部分减仓 + 冷却重启重置 + 行业 fallback。其余功能见 [RELEASE-NOTES-v1.0.67.md](RELEASE-NOTES-v1.0.67.md)/1.0.66 notes。

# D-01 Cockpit v1.0.66 — 模型移除/加载/说明 + 训练室选基座再训练/自动门控 + v3 live 可用 + 双轨（实盘主+模拟影子）+ 人话决策链 + 演化 v2 + 全市场 paper 数据修复 + 标的排序/热力图/liveEnabled 开关/元始菜单控制

2026-12-18 · Windows x64 · **1.0.66 取代 1.0.65（1.0.63 保留；1.0.64 已撤回，1.0.65 的激活修复与 1.0.64 的 UI/决策链/数据治理/lineage 全包含）**

## 0. 当前真实状态（2026-12-18 20:50 本地）

- **安装运行**：1.0.66 PID 37480、CDP 9259（会话/loop 独立于应用重启）。
- **默认模型/交易**：`trading.mode=paper`、`liveEnabled=false`、`engine=macro`、`control=model_primary`、universe **172**、leverage 10、deploy `ys-macro-fullmarket-20261218-102343`（全市场 v2）、`timeframe=12h`（4h 无 highConf，12h/24h 才有；不改阈值、不关风控）。
- **全市场 loop**：pid 6420/33888 alive；20:06Z 首 tick 688 forecasts / 23 highConf（12h 20 + 24h 3；4h 0）；下一 16:03Z。
- **paper 已真正按模型跑**：`instruments 172`、`dataNotes 0`、`quality live 172`、tick ~2.7s；12h 高置信 20 → paper 开仓 **6 个空单**（SUI/DOT/ETHFI/FARTCOIN/ICP/INJ 等），当前 `positionsCount=6`、`opens=6`、`trades=16`（**含 risk-derisk 部分减仓的“已平仓”计数**——不是 16 个完整来回；风险监控按设计冻结新开仓，所以其它 highConf 被 `risk_frozen` 挡住）。**全部 paper，无真实新开仓。**
- **真实 OKX 账户**：无持仓、约 **5.98 U**（AMZN 已在 19:59 你点击切换时因 1.0.64 激活 bug 被平仓 @260.65，见 1.0.65 说明；1.0.65 已修复）；**没有把 paper 切回 live**；`liveEnabled=false`。当前 paper 状态只用于验证，不宣称盈利（模型无 edge）。
- 自动再训练默认 **关闭**；训练任务 0；无真实重训写入默认 state；v3 未激活（仅验证可切）；隐藏/加载实测：隐藏 archived `ys-macro-ft-20261218-064452` → 默认列表消失、`includeHidden` 可见、加载后恢复；文件未删。

## 1. 模型移除 / 加载 / 说明（task-53/58；截图 37）

- **移除（软隐藏）**：`POST /d01/api/yuanxi/models/hide {version, confirm:true}`；只写 `model-registry/hidden.json`，**不删 ckpt/report/lineage/文件**；默认列表不再显示；active 模型拒绝（`active_model`）；正被再训练任务当基座的模型拒绝（`training_base`，优先提示）；`?includeHidden=1` 返回 `hidden:true`；`load/restore` 恢复。
- **加载模型**：元始「模型与接入 → 加载模型」：搜索/筛选（已加载 / 已移除 / 外部/独立训练 / 全部）、可填外部 report/ckpt 路径或版本；内部 `models/load` 支持恢复 hidden 或注册外部/单独训练产物（校验 sha/字段/契约，只读引用/复制），加载后可被训练室选为基座。实测隐藏→默认消失→includeHidden→load→恢复成功。
- **模型说明**：每模型 `description`：一句话 summary、支持标的/资产类别/周期、特征契约、attention 有无、参数量、训练窗口/样本、阈值、evidence 覆盖、paper/live 可用性与原因、适用控制模式、限制/风险/建议（先 paper、65% 未达、无 edge、v3 evidence 稀疏、不保证）。前端「说明」展开/详情；截图 37 可见基座说明与训练室。**旧“v3 只登记/不接入”文案已改为 live_v3 可用但先 paper；不再说 v3 缺 live_v3。**
- 实测 catalog 12 个模型（4 macro + fullmarket v2 + v3_all/v3_noev/v3_all_noattn/v3_all_nochinese/v3smoke/v3ft_smoke/fmsmoke 等）；`ys-macro-v3_all-20261218-104323` `canActivate.paper=true`（description 明确“证据稀疏、无稳定 edge”）；`v3_noev`/`v3smoke`/`fmsmoke` 仍拒绝（真实原因）；live 仍要求 liveEnabled+keys+simulated=false+确认。

## 2. 训练室选基座继续训练 + 自动再训练/门控（task-52/53；截图 37/38）

- **选基座**：元始「模型再训练 · 自动门控」：基座选择器（已加载、可继续训练：macro / fullmarket_v3 / 外部；默认 active）；epochs/seeds/数据范围/备注；「用此基座继续训练」确认后 `POST /d01/api/yuanxi/models/retrain`（`{baseVersion, family:'auto', mode:'continue', initFromBase:true, epochs, seeds, dataDays, notes, autoPromote:false, confirm:true}`）。
  - **macro**：隔离工作区接既有 finetune/train，从 base 继续；新 `ft` 子版本；base/主 state 不改；holdout 门控 accepted 才发布/晋升；被拒 → 不发布、保留 incumbent。
  - **fullmarket v3**：调 `v3_train.py --init-from <base ckpt> --tag v3ft-rt-… --feature-contract all --no-copy …`（新版本、不覆盖 base；report 写 `warmStart.initFrom/parentVersion`、lineage parent；`ys-macro-v3ft_smoke-20261218-121932` 为真实小规模续训 smoke，进 catalog、未激活）。
  - 运行中：catalog.training + `retrain/status` 显示 job/状态/日志；重复启动拒绝；取消 `retrain/cancel`（需 confirm）；完成后新版本进入模型列表；`base` 未被覆盖（tests）。
  - **数据/手动权重**：训练/评估上下文（最新数据、经验/成交/笔记/证据、手动经典权重/控制配置）写入 run manifest；**v3 模型权重不能由 UI 手调**（明确写入说明），不要宣称手动权重会改 v3 权重；当前 v3 evidence train/val=0 限制保留。
- **自动再训练/门控**：训练室设置 `yuanxi.autoTrain`（默认关闭）：自动再训练开关（建议开启 paper 门控）、触发条件（间隔 / 新数据边界 / 新成交 / 新笔记 / 新经验 / 手动权重变更）、间隔、epochs/seeds/maxHours；`autoPromote: off | paper`（**没有 live 选项；live 永不自动**）；最近 gate/promotion 结果展示（accepted/rejected/promoted + previous/lineage）；`force` 手动立即运行需 confirm、受每日上限；**最终提升需 gate 通过（6 指标/安全下限/holdout）**；`live`、双轨、有持仓、active 已变等一律 skip（明确原因，不 activate/flatten）；失败不影响当前模型/loop。**当前未开启自动、未真实跑自动任务；机制/测试 8/8（含 paper-only 自动晋升、live/dual/positions 安全跳过、cancel）**。`TRAINING-ROOM.md` 写如何开、阈值与“不保证提升”。
- 测试：`yuanxi-model-lifecycle`、`yuanxi-model-retrain` 8/8（macro/v3 基座、gate 拒绝、自动晋升/安全跳过、cancel、preflight）；`evolution-view` 6/6；`fullmarket-paper-data` 11/11；`yuanxi-dual-sessions` 6/6；UI 模型管理渲染测试通过。

## 3. v3 全证据 live 推理（task-52）：不再因缺 live_v3.py 阻断

- 新 `tools/yuanshi_macro/fullmarket/live_v3.py`（~47KB）：加载 `v3_all_ckpt.pt`/report；硬校验 ALL 契约（434=361+73、8 组 73、contractHash/evidenceManifestHash/列顺序、拒绝 v2/v3_noev/smoke）；live 数据复用 v2 refresh/tail/4 profile；evidence 优先 Evidence Fabric 实时因果构建（`available_at≤entry`），失败/禁用 → **zero+mask 并如实写 `evidenceMode:'zero-mask'`、`evidenceCoverage`（groupsAvailable/Missing/allZero）**；输出与 D-01 兼容 forecast schema（`probUp/Down/Flat`、`direction`、`confidence=|probUp-0.5|`、`highConf`、`version/modelKind:'fullmarket_v3'`、`featureContract:'all'`、`thresholdUsed`、`evidence*`）；loop/once/at/refresh-cmd/状态/run 记录；不伪造。
- 真实回放（`data/yuanxi-macro/research/v3_live_real.json` + `v3_live_*`）：12:00Z **ok=true、688 forecasts、highConf 327、long 58/short 630、errors []、CPU 14.35s**；08:00Z/12:00Z evidence 约 5/8、6/8 组可用（global/narrative 缺，fills 12:00 才有）；**训练时 evidence 仅尾段、train/val mask 0 → live evidence 属 out-of-distribution**；v3 threshold **0.02777**（val tier20）→ highConf 327/688=47.5% **是低门槛，不是准确率**。**v3 无 edge/65% 未达结论不变**；v3 可用 ≠ 有效；先 paper。
- activation：`v3Capabilities` 改为 live_v3 存在+refresh+seed；`startFullmarketLoop` 按 `modelKind` 选 `live_v3.py`、传 `--macro-state-dir/--evidence-state-dir`；`ys-macro-v3_all` 等 `canActivate.paper=true`，`v3_noev`/smoke 仍拒绝；未真实激活 v3、未动默认 state。测试 `test_fullmarket_v3_live.py`/`test_v3_finetune.py` 已落盘；warm-start 真实 smoke 已跑。

## 4. 模拟盘 + 实盘同时开启/复用（task-54；`DUAL-SESSIONS.md`）

- 已实现 **live 主轨 + parallel paper shadow**（同一模型 / 同一 loop / 同一批 forecasts；不启第二 loop；单 tick 双账本）：`config.trading.parallelPaper=true` 且 `mode=live` 时双轨；`session-paper.json`/`paper-parallel.json`/`execution-paper.json` 独立；paper 用自己 positions/session/预算/组合 caps/stop/target/计数/日志，不写 live orders/positions/cooldowns；live 拒单/冷却/recovery 不阻断 paper；停 paper 不影响 live；停 live 不影响 paper；liveEnabled=false/无 keys → 只 paper；`/snapshot`、`/session` 增 `sessions:{paper,live}` + `dual`（旧顶层=主轨）；`/start?target=both&confirm=1`（真实账户空仓才可；有持仓拒绝、不静默 flatten）；`/stop?target=live|paper|both`、`/close?target=…`；activation 保留 shadow 文件/parallelPaper；paper-only 首次 both 从现有 paper 会话迁移 shadow，不丢历史。测试 6/6（同 signals 两套订单隔离、拒单冷却互不影响、独立预算/计数、停/平分离、迁移、API 源断言）。
- **差距（如实）**：只做 **live 主 + paper 影子**，**不做 paper 主 + live 并行真实下单**（需改 order-settlement/venue 账户上下文，风险大，未做）；paper shadow 未做 risk monitor 全部 derisk/lock、通知、captureSession、per-account trace/explain、/execution 分轨；`/start?target=both` 未在真实交易所账户上端到端跑（只隔离/mock + 源断言）；默认 state 仍 **paper-only**（`dual.enabled:false`；未 enable live）；**开启真实双轨必须由用户确认（真实账户空仓 + 切 live 主轨）**。

## 5. 决策链自然语言化（task-56/58；`TRACE-LANGUAGE.md`；截图 39）

- 新 `quant/yuanxi/explain.js`（TRANSLATION_RULES：actions/reasonCodes/controlModes/factorReasons/riskBlocks/evidenceGroups/modelFamilies/glossary；纯函数 `explainTrace(trace,{locale})`；中英）；`TRACE-LANGUAGE.md`（规则表/术语/维护方式/文案规范/诚实边界）。
- 元始「模型决策链 · 实时思维链」默认显示 **人话**：headline/summary + 五段解释（输入/模型/仲裁/风控/执行）+ verdict/whyNot/warnings/evidenceNote/术语；**技术五段/原 JSON 折叠到「展开技术细节」**；测试真实渲染：例如 LDO 显示“模型为主（可回退经典）。模型是主决策者；…经典净分 0.10/门槛 0.24→没到门槛；因子前三：趋势回踩均线说多（+0.51，最强）；突破指标（区间内，不表态）；冲击/事件（平静）；为什么不加仓：已经有空单持仓，再开一笔只会放大风险；为什么不卖出：既没碰到止损也没到目标…”。`data_degraded` 用“行情数据不合格/风控暂停，不是模型看空”；`model.present=false`/legacy/evidence zero/无 attention 均如实说明；不称 LLM 内心独白、不伪造。
- API：`current.explain`/`explain` 字段（或独立 `decision-explain`，由 traceView 集成）；测试 `yuanxi-trace-explain.test.mjs` 通过；UI 兼容旧 trace 字段。

## 6. 演化第三视角/概念图 v2 + 原始决策轨迹折叠（task-57/58；`EVOLUTION-VIEW.md`）

- 新 `quant/evolution-view.js`（67KB）：`/memory/concept?from=&to=` 保持旧 top-level 六阶段兼容；新增 `concept`(=`conceptV2`, `yuanshi.evolution.v2`) **12 lanes / 真实计数 / 仅真实边**：models/control/evidence/lifecycle/decisionChain/dualTrack + 原 market/decision/execution/review/experience/evolution；`thirdPerson` **10 layers**（data/models/control/evidence/memory/evolution/execution/retention/trace/trainingRoom）+ `currentState` + `whatToWatch`（真实读 catalog/config/state/evidence audit/evolution report/retention/trace；不硬编码旧 4 币/100000）；`rawLog` count/bytes/最近≤20/导出脱敏摘要/说明；`GET /memory/decision-log?format=jsonl|json&limit=1..500`；`/memory/evolution` 别名。
- UI：演化页「概念图/第三视角」消费新 payload（旧兼容）；**原「决策轨迹」不再全量铺开** → 「训练与审计日志」折叠/入口：计数、最近≤20、导出/下载、说明“原始轨迹默认只记日志，用于训练/审计；**尚未进入 v3 训练特征**（v3 用 Evidence Fabric 聚合 evidence/fills 等，trace 仅解释/审计辅助）”；不渲染几百上千行。
- 真实数据（审计时）：trace 300 条/24h、blocked data_degraded、model.valid 0（修数据前）；evidence 8组73维/1300条/尾段 mask 5.2%/快照 172 格 mask 55.2%；evolution 3 轮 0 accepted/3 rejected；retention hot/warm/cold；v3 liveReady=true 但未 active → `whatToWatch` 提示 `v3_live_ready_not_active`、`evidence_not_used_by_active`、`live_disabled`、`training_idle`；文档+6 tests。

## 7. 全市场 paper 数据修复（task-55/lead；`FULLMARKET-PAPER-DATA.md`）

- 根因：① D-01 旧 `perpBars` 并发 6≈20 req/s 打 OKX → 429/50011 不重试、无限流 → 多数回退 Binance 现货/腾讯日线；② OKX-first 未覆盖 BTC/ETH/US；③ 成功不清 stale/degraded；④ **安装版路径 bug**：`bars-okx.js` 的 `fullmarketLiveDir()` 与 `market.js` 的 `fullmarketUniverseCandidates()` 用 dev 相对路径，安装后落到 `resources\...`，读不到 `fullmarket-live-data`/universe → 只有 embedded sample（166/172），快照/OKX-first 失效，仍现货/日线降级（本项目 1.0.66 构建后实测发现并修复，加了 `C:\deepseek-harness` / homedir 候选）。
- 修复：新 `bars-okx.js` **OKX SWAP 1h 双源**（collector 权威快照 `.npz`，**仅 paper、<2h fresh** → OKX 直连；令牌桶 8 req/s+burst4、429/50011 重试、分页、`OUSDT→O-USDT-SWAP`）；`bars.js` fullmarket paper OKX-first、真实新鲜成功清 stale/degraded、live 只用直连不用快照；US 日线/现货回退仍 degraded→blocked；`macro.js/provider` 挂 `status.forecasts`、lowConf 行带 confidence/prob/高置信标志，trace 显示 `low_confidence` 不再是 invalid。
- 验证：默认 state 实测 **instruments 172、dataNotes 0、quality live 172、tick ≈2.7s**（修复前 153–166/134 notes/degraded 111）；4h 0 highConf（模型本身；最高 confidence 0.1022 < 阈值 0.1433）→ trace `skip/low_confidence`；12h 20 highConf → **paper 开 6 个空单**（DOT/ETHFI/FARTCOIN/ICP/INJ/SUI；其它 highConf 被 risk_frozen 正常挡），现在 `positionsCount=6`；`trades=16` 含 risk-derisk 部分减仓计数（口径需注意；不是完整来回数）；不在 4h 降阈值、不关风控。实盘执行价不使用快照（live 仍更严格）。

## 8. 本轮新增用户要求：排序 / 热力图 / liveEnabled 开关 / 元始菜单控制

- **标的排序不按字母**：`macroTargets` 读 `universe.json` 的 `volume24hUsd`，默认 **流动性降序**（并 `liquidityRank`）；forecast 行附 `liquidityUsd`/`heat`（高置信+置信度）；全市场预测表默认按流动性，新增排序按钮 **流动性（默认）/ 热度 / 置信度 / 名称** 与「流动性/热度」两列；无流动性元数据时保留原顺序；不改信号/仓位/执行。测试更新为集合+流动性降序断言（不再断言字母序）。
- **热力图重构**：移除逐个标的的旧格子与下方重复「行业板块热力图」；主图「全球板块热力图」只按 **国家/地区**（加密/美国加拿大/中国/亚太/欧洲等）+ **国家/地区×板块**（美股个股/指数/主流币/A股/ETF/商品等）+ **行业板块·中国（前 18，按净流入）** 聚合；面积/颜色/广度/涨跌/龙头（最多 4 个）；点聚合块看解释；数据缺失不补假值。截图 `40-heatmap.png`。**EastMoney 行业接口当前返回 0 条**（源不可用），行业板块区显示“暂不可用”；国家/地区与板块聚合正常、更丰富。诚实限制已写。
- **设置→交易与模型 增加实盘开关 liveEnabled**（截图 41）：显示当前状态/交易模式/API key 是否已配置/OKX simulated；两步确认「开启实盘开关…→确认开启（仍不会立即下单）」；关闭直接关；文案说明“只允许真实下单的总开关，不会自动切 mode/下单，不绕过风控；实盘还需实盘 API key、simulated=false、模型接入确认/flatten”。后端 `/config/save?liveEnabled=1` 原本支持；已实测页面渲染为“未开启 / 当前 paper / API key 已配置 / simulated=false”；**本次未打开它**（仍 paper、liveEnabled=false）。模型接入的“逐笔实盘未启用”提示已改为指向「设置 → 交易与模型 → 实盘开关（liveEnabled）」。
- **设置→显示与菜单 增加元始页签展示控制**（截图 42）：`allTop` 增 `['yuanxi','元始']`；专业/极简保留元始；自定义可勾选/隐藏（保存 `ui.menuV2=true`）；旧版自定义（无 menuV2）仍放行元始避免升级后入口消失；后端 `/config/save` 接 `uiMenuV2`；测试更新。
- 截图：`37-model-management.png`（模型再训练/自动门控/基座）、`38-training-room.png`、`39-trace-plain-language.png`（人话决策链）、`40-heatmap.png`（聚合热力图）、`41-live-enabled-setting.png`（实盘开关）、`42-menu-yuanxi-control.png`（元始菜单控制）；旧 `32–36` 保留。

## 9. 资产 / 测试 / 限制

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.66.exe` | 116,089,068 | `4BE20612BACD3AEDD032E53D7E31DF0E6C2940CF4C43D8EF75539CB55C2688EE` |
| `D-01-Cockpit-Setup-1.0.66.exe.blockmap` | 121,884 | `74FBC6CFACC641E49B5919F21241E563DE4BCDC3156CAB5A351A038CC26B1ADD` |
| `latest.yml` | 356 | `72823362C2D71A0C0561995D144662E4BEAB3164EC5ED0C51AB38208E056DBEF` |

latest.yml sha512 `jM4pUHChJ8D8DkYwcv3kek2XG/WGiJhPOtpuVut4mxwHTk9tQF+/TFveI114byOk9yem5NTTp9aMT+3SdvBHWA==`，size 116089068，releaseDate `2026-12-18T12:49:57.433Z`。桌面/下载放 1.0.66；1.0.65/1.0.63 保留（1.0.64 撤回）。
**测试**：D-01 全量 **688 tests / 687 pass / 1 fail**（唯一既有 Windows symlink EPERM `inspectBundle`）；`fullmarket-paper-data` 11/11、`yuanxi-model-retrain` 8/8、`yuanxi-dual-sessions` 6/6、`evolution-view` 6/6、`yuanxi-trace-explain` 通过、UI 渲染/源测试通过；bundle `--check` up to date（1,141,785 chars）；`node --check` 全部通过。YS：`live_v3.py` 真实回放/续训 smoke 报告落盘；`v3_live_real.json` 等；未重新跑 Python 全量（上轮 209 tests OK；本轮新增 v3 live/finetune 测试由 service-dev 落盘/真实回放验证）。**注意：当前 paper 的 risk-derisk 部分减仓被计入 `trades`（16 vs opens 6），完整来回口径需后续统一；UI 已写“已平仓（含手动）”但未区分部分减仓——记为待改进。**
**未做/限制**：双轨只做 live 主+paper 影子，不做 paper 主+live 并行；autoPromote 无 live（安全）；v3 live evidence 稀疏/OOD、v3 无 edge、65% 未达；未真实激活 v3/未真实切 live/未真实开 dual；自动再训练未在默认 state 开/跑；EastMoney 行业板块 0 条；paper shadow risk monitor/通知/分轨 trace 不完整；没有把“已实现可用”说成“已盈利/已实盘”；AMZN 平仓事故见 1.0.65；真实账户 5.98 U 空仓、paper 6 仓仅验证。
