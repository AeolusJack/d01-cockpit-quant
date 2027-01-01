> **已被 1.0.107 取代（挑战者梯：近失进池/跨窗累积/试验性上线+回滚；ONE 探索多样性/历史证据；修 4 bug）**

# D-01 Cockpit v1.0.106 — 经典策略候选质量修复：证据门槛、最多 1 上+1 下、6h 冷却、12h/12 笔验证；审计 4h 网格解耦 + 修复审计崩溃

2026-12-20 · Windows x64 · **1.0.106 取代 1.0.105**。按上一轮建议改**候选质量**（不放宽稳健性门槛）：权重调整从 `n≥2` 提到 `n≥10`，只有 `alignedRate≥50%` 且相对收益为正才上调；亏损/方向错配才下调；每个候选最多 **1 个最强上调 + 1 个最强下调**；候选冷却 **6h 一个**。前瞻验证从 **4h/5 笔 → 12h/12 笔**（`forward-5m-basket-12h-v4`）；稳健性审计网格保持 **12×4h×滑点×分层**，与验证窗口长度解耦。过程中发现并修复了审计脚本 421 行的窗口长度 bug（前几次审计全报错）；修复后旧候选在 12h 协议下被重验，10 个“通过单窗口”的旧噪声候选全部被稳健性拒绝，**没有放水、没有误晋级**。

## 1. 候选质量（按建议）

- `strategy-evolve.js`：
  - `MIN_CONTRIB_SAMPLE` **2→10**；`n<10` 的策略本轮不动（最新数据里 `event` n=3 不再调）。
  - 上/下调规则：`relativeReturn>0 && alignedRate>=0.5` → up；`relativeReturn<0 || alignedRate<0.45` → down；其余不动。以前 `trend` alignedRate 36.7% 仍因“相对平均亏得少”被上调，现在不会。
  - 强度 `|relativeReturn|×√n×max(0.25,alignedRate)`，只取 **最强 1 个 up + 最强 1 个 down**（以前一次最多 5 个权重变更）。
  - **候选冷却 6h**：最新活动候选（candidate/eligible）创建后 6h 内不再产生新候选（返回现有候选，`skipped:'candidate-cooldown-6h'`）；避免每 5 笔就建一个候选导致 40/60 insufficient。
  - 用当前真实 journal 预演（隔离状态，不写生产）：`shock 1.6→1.672`（15 样本，aligned 53.3%，rel +0.00972）、`capital 1.6→1.504`（109 样本，aligned 25.7%，rel −0.00085）；`trend/breakout` 不再被上调、`event` n=3 不调；5 项变更→**2 项**；6h 内第二次调用返回同候选并 `skipped:'candidate-cooldown-6h'`。
- 文案/UI 同步：权重范围 0.65–1.8；样本<10 不调；最多 1 上+1 下；12h/≥12 笔验证；经典机制/摘要/候选说明更新。

## 2. 验证窗口 4h→12h/12 笔，稳健性网格仍 12×4h

- `candidate-evaluation.js`：`version='forward-5m-basket-12h-v4'`、`forwardBars=144`、`hours=12`、`minTrades=12`；验证 replay 仍 5m 六标的篮子、同费用/压力/回撤门控。
- `audit-classic-robustness.mjs`：
  - 历史稳健性网格 `forwardBars=ROBUSTNESS_DEFAULTS.forwardBars`（48 = 4h）、`minTrades=ROBUSTNESS_DEFAULTS.minTrades`（5），维持 **12×4h** 旧协议可比性；候选验证窗口单独用 `validationBars = evaluationPolicy.warmup + evaluationPolicy.forwardBars = 294`。
  - 数据抓取/缓存/校验按两套长度：grid 198 bars、selection 294 bars；report protocol 分别写 `gridHours=4`、`validationHours=12`、`validationMinTrades=12`。
  - **发现并修复 bug**：`auditWindow` 原来对所有窗口用 `expectedBars=198` 校验；selection 294 bars 被误判不可用 → 421 行抛错（1.0.106 首次安装后 6 个审计全报 `bars not usable`）。现 `windowBars = meta.isSelection ? validationBars : expectedBars`，并以 `--bars` 缓存实测通过。
- 历史旧候选（旧 `insufficient`，旧 policy 4h）在 12h 新协议下重新验证：6 个变 eligible；旧 4h 噪声候选逐一审计。**修复后共 10 个通过单窗口的候选全部被稳健性拒绝**（均值差 −80.88、−98.82、−134.30、−139.21、−141.83、−98.82 U/窗口等；胜负 5/7–7/5；通过率 33–50% <50%；置换 p 0.74–0.90；BH 0；master m=73）。它们多数是旧公式产生的高权重/低对齐方案，**没有因为换 12h 窗口就被误晋级**。
- 当前状态（08:45Z 后）：`eligible 0、candidate 11、rejected 46（insufficient 30 + robustnessRejected 16）、rolled_back 1、superseded 2`；**promoted 0**；生效权重仍 1.6、tuning 1.35/2.1；classic-evolve 审计错误 0；`no promotion`。最新 pending 仍是 08:11Z 的旧候选（旧公式）；由于 6h 冷却，首个新质量候选约 **14:11Z** 生成，12h 验证窗口到约 **02:11Z（次日）**，再过稳健性审计才会决定是否晋级——不预告结果；届时若通过就是首个全自动经典权重进化，失败则继续保留 1.6/1.35/2.1。

## 3. 测试 / 资产 / 当前

- 全量 JS：**764 / 763 pass / 1 skipped(Windows symlink) / 0 fail**（`full-tests18.out.txt`）；新增 `strategy-quality-106.test.mjs` 2 项（6h 冷却；MIN=10/aligned≥50%/top1+1/12h v4/4h 网格解耦/audit windowBars）；更新 `contribution-attribution`、`ensemble-selfevolve`、`classic-transparency` 断言；Python 未改。
- 资产：exe **116,295,053** / SHA-256 `7CDCBD5039E11478FAA6F4674A082A77699D1C893E6A0E1EE7B68EE36C148AD9`；blockmap 121,991 / `F8B97D80FF1B997BE35BC81459288D0BAE4023C8323EE6707FA77E8B6E6C3820`；latest `8D9099B41A0E20E108B3D5CC46D35CC50768300D43B378C0447FA88B3D1FED49`；sha512 `MVZf/wkge+vZAM3xVauXSAA1zVjBH0Hu/3njRmWXXI3Cs1iOCugfz2DoaGV3wZlPm4BzX5C+uvialG7wxBjTLA==`；releaseDate `2026-12-20T08:43:23.672Z`；桌面/下载 1.0.106。
- 当前：app PID 50308（CDP 9389，唯一窗口）；ONE worker 50184（rounds 55、active r34）；live loop 51080；health ok；`/evolution/self` classic 显示生效权重 1.6/1.35/2.1、pending 旧候选、稳健性拒绝计数 16；`/llm/usage` 正常。
- 未做/待时间验证：首个新质量候选约 14:11Z、12h 验证到次日 02:11Z、之后稳健性审计；是否真正产生首个自动经典晋级只能等该窗口，不能伪造。旧 pending（08:11Z）仍按旧公式，但同样要过 12h 验证 + 稳健性；当前没有 eligible/champion。
