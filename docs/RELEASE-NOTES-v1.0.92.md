# D-01 Cockpit v1.0.92 — 经典策略首次真实自动晋级（5m 六标的篮子 4h 验证）+ edge-scaled 风险包络 + 权重归一/过期归并；附系统论文《D-01 Cockpit 量化交易系统与 YUANSHI-ONE 金融交易模型》

2026-12-19 · Windows x64 · **1.0.92 取代 1.0.91（1.0.90/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 结果先行：经典策略第一次真正出现 champion

**候选 `cand_b38290e6a579193d6c5d013`，2026-12-19 07:53:10Z 冻结，12:17:55Z 自动晋级**；写入 `config.strategies.tuning`：

| 项 | 父代（基线） | 挑战者（champion） |
|---|---:|---:|
| 策略权重 | trend…chan 全 1.6 | 1.6（本次仅调 tuning，权重不变） |
| stopMultiple | 1.35 | **1.23** |
| targetMultiple | 2.10 | **1.91** |
| 样本 | 11 笔；PF 1.4 | — |
| 验证交易 | 9 笔 | 9 笔 |
| 净收益（回放口径） | -1258.42 | **-1189.68（改善 +68.74）** |
| 压力回放（2×滑点） | -1372.10 | **-1303.41** |
| 最大回撤 | 0.38% | **0.36%** |
| 验证协议 | `forward-5m-basket-4h-v3`：BTC/ETH/SOL/BNB/XRP/DOGE 六标的 × 5m × 150 根预热 + 48 根（4h）前瞻；同一冻结 K 线、同一成本/风险 | 通过；`datasetHash` 已记录 |

**必须同时说的三件事**：
1. 这是**相对父代的改善**，不是盈利证明：-1189.68 与 -1258.42 都是负的；9 笔交易、一个 4h 窗口，统计上很弱；不保证未来。
2. 本次 champion 是 **tuning-only**（止损/止盈包络），不是九类策略权重的差异化学习。权重仍全为 1.6；九类策略的差异归因要等 `contributions` 写入 position/trade 后才能做（journal 的 `strategyIds` 几乎每笔都含全部策略）。
3. 修复过程中曾出现一次"验证用空权重、落地却写回 1.6/1.23+1.91"的不一致（候选 weights 为 `{}`）；已回滚该次并按"空权重归一为父代权重"重新验证、重新晋级。当前 config、champion 候选、验证记录三者一致：weights 1.6 / tuning 1.23+1.91。

## 2. 这轮修了什么

### 2.1 验证协议 v3：5 分钟六标的篮子 4h 前瞻
- v1：BTCUSDT 1h、168h、最少 10 笔、只认 binance-perp → 7 天窗口永远等不到；即使到期也因实际 feed 为 okx-swap 而永远报来源错误。
- v2：BTCUSDT 1h、4h、最少 2 笔 → 4h 内 0 笔交易、净 -35.15 与基线相同；全部拒绝。
- v3：6 个高流动性标的（BTC/ETH/SOL/BNB/XRP/DOGE）5m K 线，150 根预热 + 48 根（4h）前瞻，最少 5 笔交易；对父代/挑战者使用完全相同冻结数据、成本与风险。通过条件：交易≥5；挑战者净收益 > 父代；挑战者 2×滑点压力净收益 > 父代压力净收益；挑战者回撤 ≤ 父代回撤。**不要求绝对盈利**（近端行情对经典整体不利时父代也可能为负，只比较相对改善且风险不更差）。
- `verifyCandidate` 逐标的拉取篮子，`evaluateCandidate` 支持单键数组或 `{key: rows}`；要求单一一致来源（okx-swap 或 binance-perp）、连续、无缺口；记录 `keys/perKey/venueSource/datasetHash`。

### 2.2 归因与 tuning 规则：edge-scaled-risk-v2
- 旧规则：胜率低→**放宽**止损；胜率高→放宽目标；且 tuning 要 50 笔才动。实测 5m 篮子回放里，旧规则未能产生行为差异（净=父代），而**收紧**止损（1.35→1.2/1.23）同时改善净收益、压力净与回撤；放宽到 1.6 更差。
- 新规则：`c_s=min(1,n/80)`；`c_e=clamp((PF−1)/1.5,0,1)·c_s`；`f=0.90+0.10·c_e`；`stop'=clamp(stop×f,0.9,2.2)`；`target'=clamp(target×f,1.2,4.0)`。弱 edge 时只收紧止损/止盈；证据强时 f→1，保持父包络；**永不比父代更宽**。
- tuning 更新门槛从 50 笔降到 20 笔（当前 journal 40+）。本次候选样本 11 笔 PF 1.4 → f=0.909 → stop 1.23 / target 1.91；验证通过并落地。
- `evolveFromJournal` 与 `backfillLegacyTuning` 共用同一公式；所有候选记录 `tuningRule/tuningFactor`；候选自然语言解释写明 tuning 变化与系数含义。

### 2.3 冻结基线与候选一致性
- `promoteCandidate` / stale 判断只比较 `weights + tuning`（不再整段 JSON 比较，`disabled` 等字段曾造成误判）。
- 旧候选 `parent.weights={}` 修复：仅当为空时用当时/当前一致的 1.6 权重补作父代基线，标注 `tuningBackfill`。
- 旧候选 `candidate.weights={}` 修复：空权重 = 继承父代权重（不再把 `{}` 当真实候选参数去回放）；验证前归一，保证"验证的对象 = 落地的对象"。
- 晋级后 `supersedeStaleCandidates`：36 个冻结基线已过期的旧候选标记为 `superseded`，不再参与晋级，保留历史 trace；counts 分开显示。
- 只允许单次验证最多 6 个；未到期候选不消耗尝试次数；`evaluateWindow` 到期判断前置。
- `backfillLegacyTuning`：对早期 tuning 未变的候选，用冻结时 `stats`（n/winRate/PF，无未来数据）回填现行规则；`meta.tuningBackfill` 说明；回填后重走独立验证。36 个旧候选因此被重新评估，其中 4 个未通过、1 个晋级、36 个因新 champion 过期归并。

### 2.4 自进化页面（1.0.91 引入，1.0.92 更新）
- 量化 → 自进化：汇总、权重卡、自然语言时间线（最近/展开+归并）、经典卡、ONE 卡；
- 1.0.92 页面实测（20:20 本地）：`经典候选累计 41（等待 0 · 已验证 5 · 已自动晋级 1 · 拒绝 4 · 基线过期归并 36）；ONE 3 轮全部通过落地（active r3）；协调权重 0.48/0.52`；
- 冠军候选解释：`tuning stop 1.35→1.23、target 2.10→1.91（edge-scaled-risk-v2 ×0.909）…净 -1189.68 vs 基线 -1258.42（改善 +68.74，两者均可能为负）…`；截图 `docs/demo/64-self-evolution-classic-champion.png`；
- 页面机制说明、candidateText（champion/eligible/insufficient/superseded 分支）、最近排序（champion 优先、时间倒序）、`olderCount` 归并更新；`superseded` 计入 classic counts 与 summary。

### 2.5 1.0.92 运行快照
- D-01 PID 46184 / CDP 9367；ONE worker PID 47684；active `ys-macro-one-r3-20261219-115255`；next train ~20:23；live v3 loop 运行。
- 12:21Z 快照：172 标的 `signal.engine=ensemble`；**conflict 43 个** 均按加权规则选方向并缩仓（无 conflict→flat）；session running opens16/trades14；`reconcile.ok:true`、remote4；无 tickError；recovery 未阻塞。1.0.91 时该数为 conflict12；分歧增多，缩仓路径在真实使用。
- 协调权重：0.60→0.58→0.56→0.52→0.4875→**0.479/0.521**（classic/model）；0.35–0.65 边界、向 0.5 收缩、lr 0.10；理由：经典近 40 笔胜率 27.5%（edge −12pp），ONE edge +3pp → target classic 0.402/model 0.598，平滑后 0.479。
- classic-evolve 最近：`verified 5/promoted 1/stale 36/superseded 36/errors 0`；classic 状态 waiting 0；`strategy-traces.json` 2 条；strategy-candidates：champion 1、insufficient 4、superseded 36。

## 3. 系统论文（详细文档 · 去AI味 · 论文体）

新增 **`docs/YUANSHI-ONE-PAPER.md`**，约 1.7 万字，含摘要/关键词/13 节正文/4 个附录/参考：
- 缘起与问题（经典与模型相反、做空偏置、候选卡死）；
- 设计原则与不变量（风险优先、五层分离、证据优先、小步/边界/回滚、单一写入者、人保留总闸、自然语言是审计接口）；
- 系统总览与一条决策的完整路径；
- 数据与 434 维输入；
- ONE 模型：架构、标签/成本、滚动留出/warm-start、门控/自动部署、R1–R3 指标、做空偏置与横截面校准、已知问题；
- 经典策略：九类策略、候选生成、验证协议三次迭代、归因困境与回填、首次 champion 的完整数字与限制、晋级之后的 superseded 与回滚；
- 经典×模型：为什么不选谁优先、五条规则、自适应权重公式与实测、快照样例、尚未统一的执行/展示口径；
- 自进化过程：最近/归并设计、自然语言模板的生成口径、实测计数；
- 执行、风险与账本；故障与恢复；
- 实验与运行证据（1.0.92 快照、资产哈希、如何读数字）；
- 局限、失效模式、已知设计债；工程实现与审计；路线；术语/发布/设计对照/早期核心设计关系。
- 语气：不写"赋能/闭环/颠覆/精准预测"；把失败、回滚、相对改善仍为负、两次不一致晋级都写进正文；所有数字可回溯到状态文件/验证记录。

## 4. 测试 / 资产

- 定向 **28/28**：`ensemble-selfevolve`（3）、`recovery-evolve`、`world`、`macro-calibration`、`macro-forecast-ui-values`、`yuanxi-one`；其中更新了 world 的 v3 篮子 fixture 与 recovery 的 promotion 顺序断言；新增/更新断言覆盖 tuningRule、backfill、空权重归一、supersede、5m 六标的验证。
- 全量测试本轮未重跑（上一轮全量 729/727/2，两项既有外部数据失败）；不要把定向 28/28 当作全量。
- 最终 1.0.92 资产：exe **116,213,883** / SHA-256 `4553350BEF4366E8E4E19F361F5918266D6CDCB8120C517F2E1B454DD92103E0`；blockmap 121,932 / `B5D6FFF372E942B5C85ACCA7B86A65A9CB0280F539C28EFEEB132655C7DC816D`；latest 356 / `D68DF131B796D5CE0B6F4176FB8C81954B96793C43B05F642E5EC8E09A8B79A1`；sha512 `w+Ibg83v5BZNJkyO2vM6k+6EQNbh7Um6fSEwIVZ3nUCaCnbT6lFek//tze7jDDPPNZYl2HQS0ccgEz8B+su46g==`；releaseDate `2026-12-19T12:18:46.688Z`；桌面/下载 1.0.92；1.0.91 及更早保留；1.0.64 撤回。
