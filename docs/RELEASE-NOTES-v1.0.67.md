# D-01 Cockpit v1.0.67（已被 1.0.68 取代）

> 1.0.68 修复 paper 持仓明细不显示并补 v3 模型选择说明；1.0.67 的已平仓口径/冷却/行业 fallback 全部包含。见 RELEASE-NOTES-v1.0.68.md。

# D-01 Cockpit v1.0.67 — 「已平仓」计数口径修正 + 风险部分减仓冷却持久化 + 行业/板块热力图 fallback

2026-12-18 · Windows x64 · **1.0.67 取代 1.0.66（1.0.65/1.0.63 保留；1.0.64 撤回）**；包含 1.0.66 全部功能。

## 1. 修正「已平仓」把风险部分减仓也算进去的问题

- 1.0.66 实测：paper 6 个空单（opens=6, positions=6）却显示 `trades=21→31`，原因是 **risk-derisk / risk-lock 每次只平掉仓位的一部分**，却被 `noteTrades(touched)` 计入 `trades`（“已平仓”/最多笔数上限）。这不是完整来回，用户会误以为已平 21 笔。
- 1.0.67：
  - 新增 `partialCloses` 独立计数；risk-derisk / risk-lock 只增 `partialCloses`，**不再计入 `trades`**（`trades` = 完整平仓来回，含手动/模型/止盈止损/到期等）；
  - `syncTrades` 从账本回填时剔除 `reason in (risk-derisk, risk-lock)`；新增 `setTrades`/`setPartial` 做运行中精确校正（旧版已多计的 trades 会回落到真实值；停止的 run 不改写）；
  - UI 运行控制：`已平仓` 的 hint 改为“完整平仓来回（含手动）；开仓中与风险部分减仓不算”；当有部分减仓时单独显示 `风险部分减仓 / 锁盈：N 次（已实现盈亏，但不计入“已平仓”和最多笔数上限；当前完整平仓 X 笔）`；
  - 实测（1.0.67，默认 state）：**`trades=0`、`opens=6`、`positionsCount=6`、`partialCloses=31`**（本 run 没有完整平仓；AMZN 两次平仓发生在本 run 开始前，不计入）；跨重启/多 tick 保持稳定。
- **冷却持久化**：risk-derisk 的 20 分钟冷却原先只在内存，应用重启后重置 → 每次重启又减仓一半（这就是为什么 partialCloses 从 5 涨到 31）。现改为从账本里最新的 `risk-derisk/risk-lock` 交易 `closedAt` 取冷却起点，`Math.max(内存, 账本)`；重启后不再重复减仓，实测 31 稳定、不再增长。未改风控触发条件/阈值（derisk/lock/冻结照常；只是不重复扣同一窗口）。
- 测试：`yuanxi-run-control` 6/6（新增 partial 计数与 setTrades/setPartial 断言）；D-01 全量 **688/687/1**（旧 Windows symlink EPERM）；bundle `--check` up to date（1,144,843 chars）；`yuanxi-dual-sessions`、`decision-trace` 20/20。

## 2. 行业/板块热力图 fallback（东财行业源 0 条时仍有行业）

- 1.0.66 实测 EastMoney 行业接口返回 0 条 → “东财行业板块·中国”只有“暂不可用”；用户要的是行业/板块 + 国家，因此 1.0.67 增加 **按资产行业标签聚合**：
  - 静态行业映射（NVDA/AMD/AVGO/TSM/MU/INTC→半导体；AAPL→消费电子；MSFT/ORCL→软件与云；GOOGL/META→互联网平台；AMZN→电商与云；TSLA→新能源车；PLTR→软件与AI；COIN→加密金融；MSTR→加密资产；ORCL/RKLB/SOXL/XAU/XAG/CL 等）+ 组别兜底（加密资产/指数/ETF/A股个股/美股个股）；
  - 按 `行业 × 国家/地区` 聚合 tile：加权涨跌、涨/跌广度、数量、龙头前 2、点击看解释/前 4 龙头；加入 `heatTiles`/详情；**不再逐标的铺开**；
  - 东财行业板块（有数据时）仍保留前 18，源不可用时明确说明“返回 0 条，不补假数据；上方行业标签聚合仍可用”。
- 实测页面：`行业 / 板块（按行业标签 + 国家/地区聚合…）` 显示 **半导体 · 美股、互联网平台 · 美股、半导体ETF · 美股、存储/半导体 · 美股、软件与云 · 美股、黄金 · 商品、加密资产 · 加密市场…**；截图 `40-heatmap.png`（1.0.67 重拍）；`国家/地区`、`国家×板块`（ETF/指数/主流币等）保持。`data-heatmap-industries` 可测试。
- 仍限制：东财行业源本身当前不可用；A 股个股行业依赖东财，不伪造；世界页资产集以现有 `/world-live` 为准。

## 3. 当前真实状态（1.0.67，21:04 本地）

- 安装运行：1.0.67 PID 36148、CDP 9265；paper / liveEnabled=false / fullmarket v2 `ys-macro-fullmarket-20261218-102343` / control=model_primary / universe 172 / timeframe 12h；loop 6420/33888。
- 数据：instruments 172、dataNotes 0、quality live 172；paper 6 个空单（SUI/DOT/ETHFI/FARTCOIN/ICP/INJ；部分减仓后仍持仓）、`trades=0`、`opens=6`、`partialCloses=31`；真实 OKX 5.98U 空仓；无真实新开仓；未激活 v3/未开双轨/未开自动再训练；`liveEnabled=false`。
- 其余功能（模型隐藏/加载/说明、训练室选基座/自动门控、v3 live 可用、双轨 live主+paper影子、人话决策链、演化 v2/决策日志、排序、liveEnabled 开关、元始菜单控制、paper 数据 172/OKX SWAP、retention/lineage）均同 [RELEASE-NOTES-v1.0.66.md](RELEASE-NOTES-v1.0.66.md)，未回退；v3 无 edge/65% 未达/evidence OOD、dual 仅 live主+paper影子、auto 未实跑、不保证盈利等限制不变。

## 4. 资产 / 测试

| 资产 | 大小（字节） | SHA-256 |
| --- | ---: | --- |
| `D-01-Cockpit-Setup-1.0.67.exe` | 116,091,266 | `EF6F19BD7596DE643157E102711368E58A25500A03FA27AAB092724954C14026` |
| `D-01-Cockpit-Setup-1.0.67.exe.blockmap` | 121,812 | `68E323607CA8F03DCB95F7B05BAF213CF8DDE2E8F2383D99343B86762A1A7617` |
| `latest.yml` | 356 | `E33CD7A5935F53FFDC82319D165025C29417A6DAD57A7CA9E2F42813BC00B484` |

latest.yml sha512 `wZFm8E0rBXL/X2zytHunqKVdDWBU7APyC/R7SsWtyjovBOZrmmOgmER2NJI16CICUGXBaQZJ/12VT+XCy/WCdg==`，size 116091266，releaseDate `2026-12-18T13:01:45.716Z`；桌面/下载放 1.0.67；1.0.66/1.0.65/1.0.63 保留。
**测试**：D-01 全量 **688/687/1**（唯一既有 Windows symlink）；`yuanxi-run-control` 6/6、dual/decision-trace 20/20、UI/模型/retrain/paper-data/explain/evolution 测试通过；bundle up to date（1,144,843）。YS `c35339a` 未变。
**未做/限制**：risk-derisk 仍是“真实部分减仓”→只记 partialCloses；历史已停止 run 的 trades 不改写（当前 running 已校正）；风控本身仍会按设计冻结/减仓，paper 仍可能被 risk_frozen 拦；dual 仅 live+paper shadow；auto 未实跑；v3 无 edge/evidence OOD；不保证盈利。
