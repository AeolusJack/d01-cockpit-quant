# D-01 量化 · @local/d01-quant

一个「阶段自适应、合约执行、全程留痕」的量化机器，挂在 DeepSeek Harness 的侧栏里。它不只是开仓——**它把「什么时候该关机」也写进了产品**。

![D-01 量化](../../docs/images/d01-quant.png)

## 它做什么

每个 tick 走一遍固定链路，每一步都能在面板上看见：

```
取多周期 K 线 → 判阶段（五态）→ 七套规则打分 → 阶段加权合成 net
      → |net| ≥ 门槛才给方向 → 纸面记账（1%/笔，1.5x，最多 6 仓）
      → 组合风控（回撤/负向事件/下跌速度）→ 实盘镜像（可选）
```

- **五态阶段分类**（`regime.js`）：上升趋势、下降趋势、区间震荡、收敛、反转。同一套规则在不同阶段权重不同——趋势里信突破，区间里信回归。
- **七套规则**（`strategies.js`）：趋势回踩、区间突破、均值回归、冲击反击、费率拥挤、事件漂移、缠论买点。每套都写清「它在赚谁的钱」。
- **门槛**：加密/美股 `0.24`、A 股 `0.18`。0.18 在 BTC 上是负期望（实测 PF 0.89），所以不通用。
- **启动即设边界**：止盈 %、止损上限 %、运行周期 h、最多笔数。四条边界任意一条触发就停，并写复盘。
- **两步停止**：点「停止」先变成「确认停止」，再点一次才真的停——手滑一次不会平掉整本书。

## 三个视图

| 视图 | 内容 |
| --- | --- |
| **运行台** | 权益曲线（带基准）、本轮复盘、阶段与信号表、设置区、执行流水、策略库、历史回放 |
| **历史库** | 每一轮的权益曲线、成交、事件都归档在磁盘，可导出；点开看单轮详情与复盘 |
| **复盘** | 停止时自动写：本轮盈亏、胜率、盈亏比、为什么停、下一轮建议 |

## 快速开始

1. 侧栏 → 「D-01 量化」。
2. **设置 → 执行与仓位**：选通道（欧易 OKX / 币安 / 模拟盘）、填 Key，点「保存并测试」。「测试连通」只读余额与合约数，不下单。
3. **本金**：纸面盘默认 100,000 U 虚拟权益；要对齐真实账户就选「跟实盘权益」。
4. **运行控制**：填止盈 / 止损 / 周期 / 笔数上限 → 「启动量化」。
5. 想看效果就先留在**模拟盘**，所有开平仓都会进流水但不会真发单。

## 实盘的三道闸

1. `mode === 'live'`（面板上「实盘」被选中）
2. 该通道密钥齐全且测试通过
3. 单笔名义额 ≤ `trading.maxNotionalUsd`（默认 500 U）

任一条不满足就**只记账不发单**。第 3 条是硬守卫：纸面盘按 100,000 U 定仓，若直接镜像到只有 7 U 的实盘账户，交易所只会回一个看不懂的「余额不足」。超限的单会被记成 `status: rejected` 并写清原因，不会静默缩小数量（悄悄改数量等于悄悄改策略）。

平仓单（`reduceOnly`）不受名义额上限约束——该跑的时候必须能跑掉。

## 配置

配置文件：`quant/state/config.json`（**不进仓库**，`.gitignore` 已排除）。

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `trading.venue` | `okx` | `okx` / `binance` |
| `trading.mode` | `paper` | `paper` / `live` |
| `trading.liveEnabled` | `false` | 总开关 |
| `trading.maxNotionalUsd` | `500` | 单笔名义额上限 |
| `trading.okx.apiKey/apiSecret/passphrase` | `null` | 只落本机；读接口只返回 `keyMask` |
| `trading.okx.simulated` | `true` | 模拟盘 `true`，实盘 `false`；填错会得到 `50101` |
| `margin.mode` / `margin.leverage` | `isolated` / `2` | 保证金模式与杠杆 |
| `fees.takerBps` / `fees.slippageBps` | `4` / `2` | 计入纸面盈亏的手续费与滑点 |
| `exitPolicy.onStop` | `keep` | 停止时保留仓位还是清仓 |
| `archive.dir` / `archive.keepDays` | `null` / `0` | 归档目录（默认 `quant/state/archive`）与保留天数（0 = 永久） |
| `configVersion` | `3` | 配置迁移用 |

密钥写入的保护：空串、`null`、以及 `***REMOVED***` 这种掩码字符串一律视为「不修改」，避免把展示用的掩码存回去覆盖真 Key。

## 端点

全部匿名只读（写操作只有 `POST` 配置相关），失败返回 `502 { error }`。

| 路径 | 说明 |
| --- | --- |
| `GET /d01/api/health` | 版本、运行状态、磁盘用量 |
| `GET /d01/api/snapshot` | 面板主数据：账户、阶段与信号、持仓、流水摘要 |
| `GET/POST /d01/api/config` | 读写配置（秘密字段只写不读） |
| `POST /d01/api/keys` | 写密钥，支持 `clear=` 清除单个字段 |
| `GET /d01/api/venue/test?venue=okx` | 测试连通：延迟、合约数、实盘/模拟盘、可用余额 |
| `GET /d01/api/venue/positions` | 交易所侧真实持仓 |
| `GET /d01/api/venue/instruments` | 可交易合约清单 |
| `POST /d01/api/start` / `stop` / `close` | 启动 / 停止 / 立即平仓 |
| `GET /d01/api/session` | 当前轮状态与复盘 |
| `GET /d01/api/execution?limit=N` | 执行流水 |
| `GET /d01/api/archive` / `archive/session?id=` / `archive/trades?day=` | 历史归档 |
| `POST /d01/api/archive/prune` | 清理过期归档 |
| `GET /d01/api/catalog` | 标的池与策略库 |
| `GET /d01/api/backtest?key=BTCUSDT` | 单标的规则回测 |
| `POST /d01/api/mode` | 切换 paper / live |
| `POST /d01/api/reset` | 重置纸面账本 |

## 归档

每一轮都落在磁盘上，默认 `quant/state/archive/`：

```
sessions/<startedAt>.json     单轮：配置、复盘、权益曲线、成交、事件
trades/<yyyy-mm-dd>.jsonl     成交流水
equity/<yyyy-mm-dd>.jsonl     权益曲线
events/<yyyy-mm-dd>.jsonl     全部事件
index.json                    索引（列表页读它）
```

归档是 **best-effort**：所有写操作都包在 try/catch 里，磁盘满了也不会影响交易。

## 免责

这是研究与执行框架，不是收益承诺。实盘请自行控制仓位与风险；纸面回测好不代表未来好。数据与执行都依赖第三方接口，接口变更可能导致下单失败——第一次上实盘请用极小金额验证。
