# D-01 Cockpit v1.0.69（已被 1.0.70 取代）

> 1.0.70 修复 dirText 未定义 + 页签级错误隔离；1.0.69 的仓位拨盘/减仓保护/移除训练作业卡全部包含。见 RELEASE-NOTES-v1.0.70.md。

# D-01 Cockpit v1.0.69 — 单标的仓位拨盘（资金/流动性/胜率）+ 风控减仓不再削成尘埃 + 移除重复「训练作业」卡

2026-12-18 · Windows x64 · **1.0.69 取代 1.0.68（1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.68 全部修复。

## 1. 单标的仓位：不再小到尘埃，按资金/流动性/交易积累动态推荐

- 问题：1.0.66–1.0.68 的 paper 6 个空单被风险部分减仓反复削到名义 **0.01–0.02U**（保证金 0.0000–0.10U）；用户指出“单标的仓位太过于小”，要按实际资金、流动性、胜率/积累规划，给推荐区间并放宽，且人能手动拨盘。
- 新 `quant/portfolio.js`（`recommendedPositionPct` / `sizeEntry` 新参数）+ `quant/sizing-policy.js`（读 `fullmarket-live-data/universe.json` 的 `volume24hUsd`；按当前 paper 完整平仓 trades 聚胜率，排除 risk partial）：
  - **自动建议**（`positionMode=auto`，当前默认）：资金档基数 `<20U 15% / 20–100U 12% / 100–1k 10% / 1k–10k 8% / ≥10k 6%` × 流动性档（`≥50M ×1 / ≥10M ×0.9 / ≥3M ×0.75 / ≥1M ×0.6 / <1M ×0.4`）× 交易积累档（`n≥8`：胜率≥55% ×1.15、≥50% ×1.05、≥45% ×0.9、≥35% ×0.75、<35% ×0.6；n 1–2 ×0.85；n 0 或 3–7 ×1），clamp 到 **5%–30% 权益/标的**。
  - **流动性硬上限**：`notional ≤ volume24hUsd × 0.05%`（可配 0.0001–0.02）；若该上限 < 权益×5% → **`liquidity-too-low` 跳过**（大资金不做没流动性小币，避免滑点）；否则把目标名义降到流动性上限。
  - **极端止损硬上限**：`notional ≤ 权益×effectiveRisk×2×entry/stopDistance`（小账户 effectiveRisk 5%、20–100U 2%、其余 1%）；普通 20% 止损不触发，宽止损时兜底。
  - 仍走既有单标的保证金占用 ≤20%、总敞口 ≤150%、总杠杆 ≤1.5×、minNotional（小账户 0.25/0.5U；中等账户 min(25,5%权益)）上限；未改风控触发/冻结/止损止盈。
  - **当前 6U 账户**：自动推荐 **15% → ≈0.90U 名义**（10x 保证金 ≈0.09U；20% 止损约 0.18U≈3% 权益）；由原先 0.01–0.02U 的尘埃提升 ~50–90 倍，但不激进；6 仓约 5.4U 名义（90% 权益）远低于 150% 总敞口上限。
  - **手动拨盘**：量化 → 账户与盈亏 → **「仓位拨盘 · 单标的占权益」**：`自动推荐 / 手动拨盘` + 滑杆 **5%–40%** + 保存（`POST /d01/api/plan/apply {positionMode,singlePositionPct}`）；手动时按拨盘%给目标名义，仍受流动性/单标的/总敞口/风险硬上限约束。范围放宽：自动 5–30%，手动 5–40%（推荐 10–18%；小资金 15% 左右；40% 为上限，20% 止损约亏 8% 权益，不建议常态满拨）。保存后提示“下一笔新开仓生效，已有持仓不动”；截图 `docs/demo/44-sizing-dial.png`；`/d01/api/plan` 可查当前配置（已保存 auto/0.15）。
  - 配置：`sizing.positionMode='auto'|'manual'`、`singlePositionPct`、`minPositionPct=.05`、`maxPositionPct=.30`、`maxVolumeParticipationPct=.0005`；`/plan/apply` 校验范围；默认 auto（旧配置无字段也按 auto 运行）。
- 风控部分减仓保护：`risk-derisk/risk-lock` 前若“减仓后剩余名义 < max(0.1U, 权益×5%)”则 **跳过本次部分减仓**并记 `risk action=skipped`（不改变触发/冻结/止损/止盈）；现有 0.01–0.02U 残余不再被削减；新仓 0.9U 首次 50% 减仓后 0.45U，再减到 0.225U < 0.30U 下限会跳过。1.0.69 实测 `partialCloses` 36 稳定、`trades=0/opens=6/positions=6`；`trades` 仍只计完整平仓。
- 不改当前持仓：**保持目前**——未重开/加仓/平仓 6 个 paper 空单，未换模型/周期/模式；新政策作用于下一笔允许的新开仓（当前 paper 仍 `risk_frozen` 冻结新开）。
- 测试：新增 `tests/position-sizing-policy.test.mjs` 5/5；全量 **693 tests / 692 pass / 1 fail**（唯一既有 Windows symlink；一次并行时序 integration 失败单跑 28/28、全量重跑通过，属并发时序 flake）；bundle up to date（1,151,740 chars）。详见 `docs/POSITION-SIZING.md`。

## 2. 「训练作业」是什么、为什么移除

- 原「训练作业」卡片 = **旧 yuanxi_service 训练队列**（`yuanxi.jobs`，旧 generic `POST /d01/api/yuanxi/train` 的 job 列表 + 一个旧“启动训练”按钮）；不是新的全市场 v3 训练，也不是宏观元始训练室/模型再训练。
- 它**重复且已不是主路径**：与元始训练室（宏观训练/部署 status）以及「模型再训练 · 自动门控」（选基座、retrain jobs、gate/自动晋升/历史）功能重叠；旧 generic 训练按钮容易让人误以为在训练当前模型。
- 1.0.69：**从元始页移除该卡片及其“启动训练”按钮**（`data-jobs-removed-note` 说明保留在模型再训练区）；旧 job 记录仍保留在 state/日志可审计，**不删数据**；训练入口统一为：① 元始训练室（宏观模型/walk-forward/部署）② 模型再训练·自动门控（选基座继续训练 / retrain jobs / gate / 自动 paper 晋升）。截图/测试确认元始页不再出现“训练作业 / 最近 8 条 / 启动训练”旧卡；说明文字在模型再训练区顶部。

## 3. 当前真实状态（1.0.69，21:30 本地）

- 安装运行：1.0.69 PID 1704、CDP 9273；**保持 1.0.68 交易态**：paper、liveEnabled=false、fullmarket v2 `ys-macro-fullmarket-20261218-102343`、control=model_primary、universe 172、timeframe 12h、loop 6420/33888；instruments 172、dataNotes 0、quality live 172；真实 OKX 5.98U 空仓；无真实新开仓；未激活 v3、未开双轨、未开自动再训练。
- paper 6 个空单仍为 1.0.68 的小残余（0.01–0.02U；保持目前，未重开/加仓）；`trades=0 / opens=6 / partialCloses=36 / positions=6` 稳定；新开仓政策已保存 `auto/0.15`，等风控解除冻结后的下一笔新开生效。
- 真实账户 5.98U 时 OKX 合约最小名义可能 >0.9U（部分标的 5U+），**真实 live 小账户可能无法按此开仓**；paper 是研究/验证；不保证盈利；v3 无 edge/65% 未达/evidence OOD 不变。`v3ft_smoke` 仍是 smoke 不可接入（详见 `V3-MODEL-CHOICE.md`）。

## 4. 资产 / 测试

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.69.exe` | 116,097,596 | `8407A965C7E7AD89D01D5C801CA290F185CC9CAA61D95051DC3F1B244ABB6B30` |
| `D-01-Cockpit-Setup-1.0.69.exe.blockmap` | 121,899 | `479CF1DC39FCD2617B332597D2ADED472CEAB5607C04B6F7A18A5FCD6861AA5A` |
| `latest.yml` | 356 | `4E80CA7E5CD1C39E9E8ED782501C0D73485000C76B8662A574E2A628BD9DDCEE` |

latest.yml sha512 `iFlmusC56O6gUI8YvRh1oYHD5uVrzGUZj5erTZJSqiRfwpRXR91T7DIKyMbkPctuGO/y/xQjihLbq3ByG4HrcA==`，size 116097596，releaseDate `2026-12-18T13:27:00.982Z`；桌面/下载 1.0.69；1.0.68/1.0.67/1.0.66/1.0.65/1.0.63 保留；1.0.64 撤回。
**测试**：693 tests / 692 pass / 1 fail（既有 symlink）；`position-sizing-policy` 5/5；bundle up to date（1,151,740）。**限制**：auto/手动新政策只对下一笔新开仓；存量仍小；风控冻结期间无法用新仓验证真实成交；live 未真实切；小账户交易所最小名义可能高于 0.9U；不保证盈利；dual 仅 live 主+paper 影子；auto 未实跑；v3 无 edge。
