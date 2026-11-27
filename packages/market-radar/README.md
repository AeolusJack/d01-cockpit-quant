# D-01 行情 · @local/market-radar

A 股、币圈、美股合约三合一的行情看板，挂在 DeepSeek Harness 的侧栏里。看的是「钱在往哪走」，不是「K 线长什么样」。

![D-01 行情 · A 股](../../docs/images/market-radar-cn.png)

## 它回答什么

- **今天哪个板块在领涨，龙头是谁**：板块热力矩阵按涨幅上色，红块里标出该板块的龙头股与「板块成交额 / 上涨家数」。点龙头直接看分时。
- **涨跌结构健康吗**：上涨占比、涨停/跌停家数、中位涨幅、涨停梯队（几板有几家）。指数涨但上涨占比 < 35% 的时候，「多数个股在跌」这件事比指数重要。
- **主力钱往哪去**：行业主力净流入/流出前几名。
- **币圈的龙头是谁**：市值榜 TOP 20（灰条是榜内占比），以及剔除稳定币/封装币/杠杆代币后的涨跌幅榜与成交额榜。
- **现在该进攻还是防守**：全球资金与事件区给一个 `偏多 / 中性 / 偏空` 的定调，附带动因拆解和防守板块白名单。
- **为什么涨/跌**：每个页签都有「涨跌归因」块，用当日指标推到结论，不是模型编的。

## 三个页签

| 页签 | 内容 |
| --- | --- |
| **A 股** | 七大指数卡（含分时）、板块热力矩阵、主力资金、涨幅榜 / 主力净流入榜、涨停梯队、领涨概念、涨跌归因 |
| **币圈** | BTC/ETH/BNB/SOL/XRP/DOGE 头部卡、BTC K 线（15m–1d）、恐慌贪婪、市值榜 TOP 20、涨跌幅榜 / 成交额榜、涨跌归因 |
| **合约** | 美股合约综合指数（对 SPY 的相对强度）、板块强弱、全球资金与事件、合约行情表（含加密永续）、异常监控、走势预测 |

## 安装

```bash
# 方式一：在 DSH 的插件管理器里选目录
# 方式二：让 Agent 执行
plugin_manager install_bundle target=<本目录绝对路径>
```

装好后侧栏会出现「D-01 行情」。**改完源码要重载 bundle 才生效**：

```
plugin_manager set_bundle target='@local/market-radar' enabled=true
```

## 端点

全部匿名只读，失败返回 `502 { error }`。

| 路径 | 说明 | 缓存 |
| --- | --- | --- |
| `GET /market-radar/api/health` | 版本与自检 | — |
| `GET /market-radar/api/cn` | A 股：指数、板块、龙头、资金、涨停梯队 | 15–60s |
| `GET /market-radar/api/crypto` | 币圈：全市场、市值榜、恐慌贪婪、稳定币、TVL | 15–900s |
| `GET /market-radar/api/equity` | 美股合约：行情表、板块强弱、异常 | 5s |
| `GET /market-radar/api/equity/klines?key=BTCUSDT&interval=1h&limit=120` | 合约 K 线 | 不缓存 |
| `GET /market-radar/api/equity/forecast?key=NVDAUSDT` | 走势预测（技术面 + 资金面） | 不缓存 |
| `GET /market-radar/api/klines?symbol=sh000001&interval=1d&limit=120` | A 股 / 指数 K 线 | 不缓存 |
| `GET /market-radar/api/macro` | 全球资金与事件定调 | 60s |
| `GET /market-radar/api/update` | 安装版本、最新发布版本、安装来源、上次更新结果 | 5min（提交与清单）|
| `POST /market-radar/api/update/apply` | 让插件管理器把组合包重装到最新提交（失败原因写回 `/update`）| 不缓存 |

`key` 既接受基础资产（`BTC`、`NVDA`），也接受合约符号（`BTCUSDT`、`NVDAUSDT`）。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MARKET_RADAR_PROXY` | 代理地址，优先级最高，如 `http://127.0.0.1:7897` |
| `HTTPS_PROXY` / `ALL_PROXY` | 标准的代理变量，会被识别 |

没有配代理时按 `127.0.0.1:7897 → 7890 → 10809` 试（覆盖 Clash / V2Ray 的默认端口）。直连优先，只有失败才走代理。

默认直连可用的源：Binance 公共镜像、CoinLore、Alternative.me、DefiLlama、东方财富、新浪财经。需要代理的：`fapi.binance.com`、`www.okx.com`、CoinGecko。

## 口径与免责

- 涨幅榜：24h 成交额 ≥ 2000 万美元、|涨跌| ≤ 45%，已剔除稳定币、封装币、代币化股票、杠杆代币。
- 市值榜的「占比」是榜内占比，不是全市场占比。
- 「龙头」= 板块内涨幅第一且有成交额，不是市值第一。
- 数据来自公开接口，15s–60s 缓存，只够做观察与研究，**不构成投资建议**。

更细的来源、陷阱与缓存时长见 [docs/DATA-SOURCES.md](../../docs/DATA-SOURCES.md)，整体设计见 [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md)。
