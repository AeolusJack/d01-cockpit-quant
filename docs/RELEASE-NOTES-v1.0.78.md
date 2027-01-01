# D-01 Cockpit v1.0.78（已被 1.0.79 取代）

> 1.0.79 修复 tick 快照 playbook 作用域导致的不刷新，净敞口建仓期 grace，方向判定可见。见 RELEASE-NOTES-v1.0.79.md。

# D-01 Cockpit v1.0.78 — 修复「距止盈/距止损」进度条瞬间拉满（0..1 与百分比单位混用）

2026-12-19 · Windows x64 · **1.0.78 取代 1.0.77（1.0.76/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 你看到的问题 & 根因

- 现象：`距止盈 0.20% / 23%`，但进度条宽度 **89%**（接近拉满）——数值很小、条却很快。`距止损 0.00% / 12%` 宽度 0%（正常）。
- 根因：**1.0.76 改 RunCard 实盘进度时多乘了 100**。
  - `ProgressBar` 的约定是 `value ∈ [0,1]`，内部再 `value*100%` 作为宽度（旧服务端 `progress.progressToProfit` 也是 0..1 的小数，如 0.046=4.6%）；
  - 1.0.76 写成 `(changePct / tpGoal) * 100`：0.20% / 23% = 0.0087 → 乘 100 成 **0.87** → 宽度 87% → 再大一点就被 clamp 成 100%（所以看起来“那么快/直接满”）；这不是实际达标，也不是目标变小/权益算错。
  - 数值标签 `0.20% / 23%` 本身是对的，错的只有条宽。

## 2. 1.0.78 修复

- `liveProgressToProfit = clamp(changePct / tpGoal, 0, 1)`（不再 ×100）；`liveProgressToLoss = clamp(-changePct / slGoal, 0, 1)`；服务端兜底值也 clamp 到 0..1。
- `ProgressBar` 宽度改为 0.1% 精度：`(clamp(value,0,1)*100).toFixed(1)%`（原来四舍五入到整数，0.5% 会显示 0%）；现在 `0.20%/23%` → 约 **0.9%** 宽（应显示的细微进度），不会 87%/100%。
- 达标/止损进度条现在与标签、实盘权益/本轮基准一致（仍用 `/live/account` 实盘权益 + 本轮 baseline，见 1.0.76）；仅显示修正，不影响任何下单/风控/止损逻辑。
- 测试：新增 `tests/progress-bar.test.mjs` **1/1**（断言 ProgressBar 0..1→×100；live 进度是 fraction 不再 ×100；数值 sanity：0.20%/23%≈0.0087→约 0.9% 宽；0.20%/12% 亏损侧=0）；全量上一版 716/714/2（旧 symlink + Binance 418 外部）；本轮定向 1/1 + 实际 UI 已验；bundle 1,204,450 chars。

## 3. 实测（1.0.78，当前）

- 安装运行：PID 14368 / CDP 9305；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary；session running。
- 当前实盘：1 仓 EIGENUSDT；`live/account equity≈5.8731`；session baseline 5.87、`goals.profitPct=23 / lossPct=12 / hours=68 / maxTrades=540`。
- 面板实际：`距止盈 0.03% / 23%` → 条宽 **0.2%**（不是 100%）；`距止损 0.00% / 12%` → **0%**；`本轮权益 5.87`（与实盘一致）。
- 截图：`docs/demo/53-progress-bar-fixed.png`。
- 附注：`距止盈` 是“本轮权益相对本轮基准的涨幅 / 目标涨幅”（当前 baseline 5.87 → 权益约 5.873，涨幅 0.03% / 目标 23%），不是“离某个价格还差多少”；`距止损` 是“回撤幅度 / 允许亏损 12%”。因为当前只涨 0.03%，条应几乎为空——这是正确表现；等涨幅真正接近 23% 才会接近满。若目标/基准改了，条会跟着重算；若方向相反（浮亏），`距止盈` 为 0、`距止损` 才增长。

## 4. 当前状态 / 限制

- 1 仓 EIGENUSDT（本轮新开 1、继承 0；你平光后新 run 已重新开 1 笔）——说明平光后多空/市场限制已不是幽灵 6 仓；当前限制面板显示 `净敞口 24.6%/10%`、`空占比 100%/30%（≥2 仓生效）`、`crypto 1/1` → 新空被 2 项拦（因你 `maxNet=10`、`cryptoMaxShare=5%` 配额 1）；反向对冲/等信号或按面板建议调。
- 当前拨盘保持你设置：maxPositions 13、maxHeat 17.5、maxNet 10、maxSide 30、minBal 2、市场占比 5/5/5%、权重 0.1/0.1/0.1、hedgeBoost 0、hedgeSize 30%、manual 30%、manualNotionalUsd 0、profitLock on/20/50；我未改回。
- 未激活 v3/未开双轨/未开自动再训练；v3 无 edge/65% 未达不变；不保证盈利。

## 5. 资产

exe **116,141,474** / SHA-256 `35188EF5152BB82C0CA99C290655108E5B80C6266759C4504933A1C4BB73ABD1`；blockmap 121,906 / `4CEEE7013A793306D493DE20B1F40276FB969DC19A0B489830FE689139783AF0`；latest 356 / `76FD3C42B08390DB3AB29D32F5D7FC92F7EFFA8A180AB942F2589A2869B2BF49`；sha512 `pBRrCGe9bb9FtbqNXqm4CKxqDG4WjRZ5KbgqX2pUZyyYjxL7qXEoafWuYqPPp7zLfwb9eqxF2fep8N/25GTqyg==`；releaseDate `2026-12-18T16:39:57.532Z`；桌面/下载 1.0.78；1.0.77 及更早保留；1.0.64 撤回。截图 53。
