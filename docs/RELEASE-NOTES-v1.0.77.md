# D-01 Cockpit v1.0.77（已被 1.0.78 取代）

> 1.0.78 修复距止盈/距止损进度条单位导致的瞬间拉满。见 RELEASE-NOTES-v1.0.78.md。

# D-01 Cockpit v1.0.77 — 修复“平光所有仓后仍显示旧多空限制”的幽灵提示（实时持仓/权益一致）

2026-12-19 · Windows x64 · **1.0.77 取代 1.0.76（1.0.75/…/1.0.63 保留；1.0.64 撤回）**。

## 1. 你看到的问题 & 根因

- 现象：平掉所有仓并重启后，面板顶部显示 `持仓 0（本轮新开 0 · 继承 0）· 实盘权益 5.88 · 可开余量 13`，但同一块里仍显示：
  `净敞口 82.7%/10%`、`单边占比 0%多 / 100%空/30%`、`市场 crypto 6/1`、`当前同向新开被 3 项限制拦住`，还要你调 `maxNetExposurePct≥83 / maxSideSharePct≥100 / cryptoMaxSharePct≥54`。
- 根因：**`/d01/api/playbook` 兜底把多空/市场统计用“旧快照”里的 6 个仓算**（旧 run 的空单），而面板的持仓/权益读的是 `/live/account` 实时值 0 仓/5.88 → 两块数据不同源；平仓后旧快照未随实时刷新，就出现“持仓 0 但净空 82.7%、crypto 6/1”的幽灵限制。**不是真的被限制；不是 maxPositions（0/13）；也不是多空层还认为你有 6 仓。**
- 原 1.0.76 只在 `playbook` 兜底里用 `lastGood` 快照（可能几十分钟前的），没有把实时持仓/权益传进去；且前端没有“实时持仓数 vs 旧均衡 total 不一致”的防护。

## 2. 1.0.77 修复

- **后端 `/playbook` 改为按此刻交易所真实账户计算 balance**：
  - live 时直接调用 `okxBalance()` + `okxPositions()`（或 venue 对应函数），用实时持仓（含 side/qty/price/market）+ 实时权益；`/playbook` 返回 `balanceSource:'live'`、`liveEquity`；只有非 live/取不到才退回快照。
  - 平光后：`balance.total=0`、`netExposurePct=0`、`market crypto 0`、`sideShare 0/0` → 不再有旧的 6 仓/82.7%/crypto 6/1。
- **前端 `LimitStatusPanel` 加数据新鲜度守卫**：
  - 实时持仓数（`/live/account`）与 `balance.total` 不一致时，标记 `balStale`、**忽略旧多空/市场配额统计**（`bal=null`），只显示 `data-limits-stale`：“多空统计同步中：实时持仓 X 与旧均衡统计 Y 不一致（旧快照），已忽略旧的多空/市场配额拦截，不再显示幽灵限制”；不会再弹出假的“3 项限制/要调 ≥83%”；
  - 持仓 0 时 `组合热度` 强制按 0 计算（不会拿旧持仓止损算）；`posCount` 以实时持仓为准（live 返回 0 就是 0，不退回旧快照数组）。
- **0 仓时的文案修正**：
  - 不再写“为什么还是 0 笔：这 0 笔里……”；改为 **`为什么现在 0 笔（还没新开）`**；
  - 无拦截时明确：**`没有触发最大限制（限额见上），不是被仓位/多空/市场配额拦住。0 笔通常是本轮尚无合格信号 / 新 run 首个 tick 还没完成 / 信号未达门槛，或冷却、风控、热度等其它闸门`**；
  - 有拦截时才显示 `当前同向新开被 N 项限制拦住` + `要放开`；0 仓时限额应显示 `净敞口 0.0%/10% · 单边 0%多/0%空/30% · crypto 0/1 · us 0/1 · other 0/1`。
- 后端 `/playbook` 的 balance 现在与 `/live/account` 的持仓/权益同源；`LimitStatusPanel` 的持仓、权益、热度、限额、拦截也全部同一实时源；旧快照只在 `/snapshot` 尚未刷新时提供信号/标的列表，不再用于多空限制。

## 3. 实测结果（1.0.77，平光重启后）

- `live/account`：**positions=0、equity=5.8755**；`/playbook`：`session=running`、**`balanceSource=live`、`liveEquity=5.8755`、balance.total=0、netExposurePct=0、long=0/short=0、market crypto/us/other=0、caps 1/1/1**。
- 面板实际文字：
  - `持仓 0（本轮新开 0 · 继承上一轮 0）· 可开余量 13 笔 · 实盘权益 5.88`
  - **`未触发最大限制（是否开还要看信号/其它闸门）`**
  - `限额一览：最大持仓 0/13 · 组合热度 0.00%/17.5% · 净敞口 0.0%/10% · 单边占比 0%多 / 0%空/30%（≥2 仓生效）· 市场 crypto 0/1 · us 0/1 · other 0/1 …`
  - **`为什么现在 0 笔（还没新开）：当前持仓 0（本轮新开 0 · 继承 0）；没有触发最大限制（限额见上），不是被仓位/多空/市场配额拦住。0 笔通常是本轮尚无合格信号 / 新 run 首个 tick 还没完成 / 信号未达门槛，或冷却、风控、热度等其它闸门；等下一 tick 或看诊断。`**
  - 没有任何 `当前同向新开被 3 项限制拦住` / `要放开 …maxNetExposurePct≥83` 的幽灵提示。
- 截图：`docs/demo/52-zero-ghost-limit-fixed.png`。
- 测试：`tests/limits-notice.test.mjs` 更新为 **3/3**（原 2 项 + 新增“平光/重启：/playbook 用实时交易所持仓/权益，前端忽略旧 balance 并去掉幽灵限制”）；源码断言 `/playbook` 调 `okxPositions`、`balanceSource:'live'`、`balStale`、`data-limits-stale`、`为什么现在 0 笔`、无拦截文案；实际 UI 已验证。全量上一版 716/714/2（旧 symlink + Binance 418 外部），本轮小改定向 3/3 + 实际 live 验证；bundle 1,204,174 chars。

## 4. 当前状态

- 安装运行 1.0.77：PID 17692 / CDP 9301；live、liveEnabled=true、OKX simulated=false、fullmarket v2、12h、control=model_primary；session running（你重开）；**实时 0 仓、实盘权益约 5.8755**；本轮新开 0、继承 0。
- 当前拨盘保持你的设置：`maxPositions=13`、`maxHeat=17.5`、`maxPerMarket=15`、`maxSameSide=10`、`minBalancePositions=2`、`maxSideSharePct=30`、`maxNetExposurePct=10`、`hedgeBoostPct=0`、`hedgeSizeMultPct=30`、weights 0.1/0.1/0.1、市场占比 5/5/5%、`manualNotionalUsd=0`、`positionMode=manual/0.30`、profitLock on 20/50；**未改你的拨盘**。
- 0 仓时这些多空上限**不应生效**（没有同向/净敞口/市场占用）；新开与否看模型信号/门槛/冷却/冻结/热度等。若你重启后仍 0 笔，先看 `未触发最大限制 → 为什么现在 0 笔` 的说明、信号诊断（conviction 是否低于门槛 / 方向 flat / 冷却 / 风控冻结 / 数据质量等）；不要再去把净敞口/单边/市场占比调大——那与 0 仓无关。
- 若想放宽信号/开仓门槛：当前 `entryThreshold` 等由拨盘/模型控制；权重 0.1 只影响排序、不影响是否有信号；hedgeBoost 0/对冲仓位 30% 只在有反向信号时起作用；没有信号不会开。
- 限制：若交易所接口暂时取不到，会回退旧快照并在面板标“多空统计同步中/旧统计”，不会当真实限制；下一 tick/刷新后重算；不保证盈利。

## 5. 资产 / 测试

- exe **116,141,193** / SHA-256 `3D4B9AEC543517A41A1F89AF2426A1BB0045743E1FD4E04C61AF708A688A2AD8`；blockmap 121,931 / `FC404BBE8014F2C3C804EDFD3B55EF6CB7320B2345877CAB2968D9921C6937BC`；latest 356 / `F58B7E10F855C7F4CE627A7D942D5A58C479264E30E8330F63D7F12CCBCD38E9`；sha512 `x2KAGoiNWmLbKyFWdnpTt7eI7t+DQ/VRskDxSp28TGh+KHcC4LuBb5BoByEXSfUTK82OvpIqPB6jPExv84kcoA==`；releaseDate `2026-12-18T16:32:42.448Z`；桌面/下载 1.0.77；1.0.76 及更早保留；1.0.64 撤回。
- 全量上一版 716/714/2；`limits-notice` 3/3；bundle 1,204,174 chars；截图 52。
